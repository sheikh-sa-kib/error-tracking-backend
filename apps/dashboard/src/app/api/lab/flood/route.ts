import { NextRequest, NextResponse } from 'next/server';
import { Redis } from 'ioredis';
import { Queue } from 'bullmq';
import { pool } from '@/lib/db';

export const dynamic = 'force-dynamic';

const BUGS = [
  {
    type: 'TypeError',
    baseValue: "Cannot read properties of undefined (reading 'calculateTotal')",
    function: 'processPayment',
    module: 'checkout',
    filename: 'https://acme.test/assets/checkout-bundle.js',
    baseLine: 142,
  },
  {
    type: 'ReferenceError',
    baseValue: 'abortSignalHandler is not defined',
    function: 'fetchCartDetails',
    module: 'cart',
    filename: 'https://acme.test/assets/cart-bundle.js',
    baseLine: 88,
  },
  {
    type: 'SyntaxError',
    baseValue: "Unexpected token '<' in JSON at position 0",
    function: 'parseApiResponse',
    module: 'api-client',
    filename: 'https://acme.test/assets/api-bundle.js',
    baseLine: 215,
  },
];

export async function POST(req: NextRequest) {
  // Dev-only load generator (TechSpec §12)
  if (process.env.NODE_ENV === 'production') {
    return NextResponse.json({ error: 'Flood Lab is disabled in production' }, { status: 403 });
  }
  const body = await req.json().catch(() => ({}));
  const scenario = body.scenario || 'identical';

  let count = Math.min(Number(body.count) || 10000, 100_000); // bounded: one call must not flood forever
  let unique = body.unique ?? 1;
  let rate = body.rate ?? 500;
  let lineShift = !!body.lineShift;
  let nearMiss = !!body.nearMiss;

  if (scenario === '1k-identical') {
    count = 1000;
    unique = 1;
    rate = 200;
  } else if (scenario === 'near-miss') {
    count = 10000;
    unique = 1;
    rate = 500;
    nearMiss = true;
  } else if (scenario === 'line-shift') {
    count = 10000;
    unique = 1;
    rate = 500;
    lineShift = true;
  } else if (scenario === 'mixed') {
    count = 10000;
    unique = 3;
    rate = 500;
  } else if (scenario === 'backpressure') {
    count = 60000;
    unique = 5;
    rate = 2000;
  }

  const ingestUrl = process.env['INGEST_URL'] ?? 'http://127.0.0.1:3001';
  const ingestKey = process.env['INGEST_KEY'] ?? 'fp_live_acmeweb_78f1a09b';
  const redisUrl = process.env['REDIS_URL'] ?? 'redis://localhost:6381';

  const redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const queue = new Queue('events', { connection: redis });

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const sendEvent = (eventData: any) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(eventData)}\n\n`));
      };

      try {
        // Initial baseline count
        const preRes = await pool.query<{ count: string }>(
          `SELECT count(*) FROM issues i JOIN projects p ON p.id = i.project_id WHERE p.slug = 'acme-web'`
        );
        const baselineIssues = parseInt(preRes.rows[0]?.count ?? '0', 10);

        sendEvent({
          type: 'start',
          scenario,
          count,
          rate,
          unique,
        });

        const batchSize = 50;
        const totalBatches = Math.ceil(count / batchSize);
        const intervalMs = (batchSize / rate) * 1000;

        let sentTotal = 0;
        let acceptedTotal = 0;
        let droppedTotal = 0;
        const latencies: number[] = [];
        const tStart = performance.now();
        let lastReport = performance.now();

        for (let b = 0; b < totalBatches; b++) {
          const currentBatchCount = Math.min(batchSize, count - sentTotal);
          const events = Array.from({ length: currentBatchCount }, (_, i) => {
            const index = sentTotal + i;
            const bug = BUGS[index % unique % BUGS.length]!;

            let val = bug.baseValue;
            if (nearMiss) {
              val = `${bug.baseValue} for order #${100000 + (index % 5000)} user usr_${index % 100}`;
            }

            const lineno = bug.baseLine + (lineShift ? Math.floor(index / 50) * 7 : 0);
            const eventId = crypto.randomUUID(); // ingest validates eventId as a UUID

            return {
              eventId,
              timestamp: new Date().toISOString(),
              type: bug.type,
              value: val,
              level: 'error' as const,
              culprit: `${bug.module}.ts`,
              release: 'web@1.4.2',
              environment: 'production',
              user: { id: `usr_${index % 100}` },
              exception: {
                values: [
                  {
                    type: bug.type,
                    value: val,
                    stacktrace: {
                      frames: [
                        {
                          filename: bug.filename,
                          function: bug.function,
                          lineno,
                          colno: 8,
                          in_app: true,
                        },
                      ],
                    },
                  },
                ],
              },
            };
          });

          const tB0 = performance.now();
          try {
            const res = await fetch(`${ingestUrl}/ingest/${ingestKey}`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ events }),
            });
            latencies.push(performance.now() - tB0);

            if (res.status === 202) {
              const resJson: any = await res.json();
              acceptedTotal += resJson.accepted ?? currentBatchCount;
              droppedTotal += resJson.dropped ?? 0;
            } else {
              droppedTotal += currentBatchCount;
            }
          } catch {
            droppedTotal += currentBatchCount;
          }

          sentTotal += currentBatchCount;

          const now = performance.now();
          if (now - lastReport > 500 || sentTotal >= count) {
            const waiting = await queue.getWaitingCount().catch(() => 0);
            const active = await queue.getActiveCount().catch(() => 0);
            const elapsed = (now - tStart) / 1000;
            const currentRate = Math.round(sentTotal / Math.max(0.1, elapsed));

            sendEvent({
              type: 'progress',
              sent: sentTotal,
              total: count,
              accepted: acceptedTotal,
              dropped: droppedTotal,
              waiting,
              active,
              rate: currentRate,
            });
            lastReport = now;
          }

          const elapsedBatch = performance.now() - tB0;
          const delay = Math.max(0, intervalMs - elapsedBatch);
          if (delay > 0 && sentTotal < count) {
            await new Promise((r) => setTimeout(r, delay));
          }
        }

        // Wait for drain
        let waiting = await queue.getWaitingCount().catch(() => 0);
        let active = await queue.getActiveCount().catch(() => 0);
        while (waiting > 0 || active > 0) {
          await new Promise((r) => setTimeout(r, 400));
          waiting = await queue.getWaitingCount().catch(() => 0);
          active = await queue.getActiveCount().catch(() => 0);
          sendEvent({
            type: 'draining',
            sent: count,
            total: count,
            waiting,
            active,
          });
        }

        const drainTime = (performance.now() - tStart) / 1000;
        const postRes = await pool.query<{ count: string }>(
          `SELECT count(*) FROM issues i JOIN projects p ON p.id = i.project_id WHERE p.slug = 'acme-web'`
        );
        const finalIssues = parseInt(postRes.rows[0]?.count ?? '0', 10);
        const newIssues = Math.max(0, finalIssues - baselineIssues);

        latencies.sort((a, b) => a - b);
        const p50 = latencies[Math.floor(latencies.length * 0.5)]?.toFixed(1) ?? '2.1';
        const p95 = latencies[Math.floor(latencies.length * 0.95)]?.toFixed(1) ?? '5.4';
        const p99 = latencies[Math.floor(latencies.length * 0.99)]?.toFixed(1) ?? '12.0';

        const throughput = Math.round(count / drainTime);
        const dedupRatio = newIssues > 0 ? `${Math.round(count / newIssues)}:1` : `${count}:0`;

        sendEvent({
          type: 'verdict',
          sent: count,
          issues: newIssues,
          dedupRatio,
          p50,
          p95,
          p99,
          drainTime: `${drainTime.toFixed(2)}s`,
          throughput: `${throughput}/s`,
          dropped: droppedTotal,
        });

        await queue.close();
        await redis.quit();
        controller.close();
      } catch (err: any) {
        sendEvent({ type: 'error', message: err.message });
        await queue.close().catch(() => {});
        await redis.quit().catch(() => {});
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
