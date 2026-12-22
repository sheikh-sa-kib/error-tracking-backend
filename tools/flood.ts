#!/usr/bin/env node

// ─── Flood Lab Driver CLI (T11.1) ───
// High-throughput generator demonstrating the core fingerprinting invariants.
// Usage:
//   npm run flood -- --count 10000 --unique 1 --rate 500
//   npm run flood -- --count 10000 --near-miss
//   npm run flood -- --count 10000 --line-shift
//   npm run flood -- --count 10000 --unique 3

import { Redis } from 'ioredis';
import pg from 'pg';
import { Queue } from 'bullmq';

interface FloodArgs {
  count: number;
  unique: number;
  rate: number;
  lineShift: boolean;
  nearMiss: boolean;
  url: string;
  key: string;
  batchSize: number;
  waitDrain: boolean;
}

function parseArgs(): FloodArgs {
  const argv = process.argv.slice(2);
  const getArg = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx !== -1 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
  };
  const hasFlag = (flag: string): boolean => argv.includes(flag);

  return {
    count: parseInt(getArg('--count') ?? '10000', 10),
    unique: parseInt(getArg('--unique') ?? '1', 10),
    rate: parseInt(getArg('--rate') ?? '500', 10),
    lineShift: hasFlag('--line-shift'),
    nearMiss: hasFlag('--near-miss'),
    url: getArg('--url') ?? process.env['INGEST_URL'] ?? 'http://127.0.0.1:3001',
    key: getArg('--key') ?? process.env['INGEST_KEY'] ?? 'fp_live_acmeweb_78f1a09b',
    batchSize: parseInt(getArg('--batch') ?? '50', 10),
    waitDrain: !hasFlag('--no-drain'),
  };
}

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

function generateEvent(
  index: number,
  args: FloodArgs
): {
  eventId: string;
  timestamp: string;
  type: string;
  value: string;
  level: 'error' | 'fatal';
  culprit: string;
  release: string;
  environment: string;
  user?: { id: string };
  exception: {
    values: Array<{
      type: string;
      value: string;
      stacktrace: {
        frames: Array<{
          filename: string;
          function: string;
          lineno: number;
          colno: number;
          in_app: boolean;
        }>;
      };
    }>;
  };
} {
  const bugIndex = index % args.unique;
  const bug = BUGS[bugIndex % BUGS.length]!;

  let value = bug.baseValue;
  if (args.nearMiss) {
    // Inject dynamic IDs to test normalisation
    const orderId = 100000 + (index % 5000);
    const userId = 80000 + (index % 3000);
    value = `${bug.baseValue} for order #${orderId} (user: usr_${userId})`;
  }

  // Line shift: line numbers increment every 50 events
  const lineShiftOffset = args.lineShift ? Math.floor(index / 50) * 7 : 0;
  const lineno = bug.baseLine + lineShiftOffset;

  const eventId = crypto.randomUUID(); // ingest validates eventId as a UUID

  return {
    eventId,
    timestamp: new Date().toISOString(),
    type: bug.type,
    value,
    level: 'error',
    culprit: `${bug.module}.ts`,
    release: 'web@1.4.2',
    environment: 'production',
    user: { id: `usr_${index % 100}` },
    exception: {
      values: [
        {
          type: bug.type,
          value,
          stacktrace: {
            frames: [
              {
                filename: 'https://acme.test/assets/vendor-chunk.js',
                function: 'dispatchAction',
                lineno: 1050,
                colno: 12,
                in_app: false,
              },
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
}

async function main() {
  const args = parseArgs();

  console.log('╔══════════════════════════════════════════════════════════════════════╗');
  console.log('║                   FINGERPRINT FLOOD LAB DRIVER                       ║');
  console.log('╚══════════════════════════════════════════════════════════════════════╝');
  console.log(`Target:       ${args.url}/ingest/${args.key}`);
  console.log(`Events:       ${args.count.toLocaleString()}`);
  console.log(`Distinct:     ${args.unique} bug(s)`);
  console.log(`Target Rate:  ${args.rate}/s`);
  console.log(`Line Shift:   ${args.lineShift ? 'YES (+7 per 50 events)' : 'NO'}`);
  console.log(`Near Miss:    ${args.nearMiss ? 'YES (IDs in message)' : 'NO'}`);
  console.log(`Batch Size:   ${args.batchSize}`);
  console.log('────────────────────────────────────────────────────────────────────────');

  const redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6381');
  const pool = new pg.Pool({
    connectionString:
      process.env['DATABASE_URL'] ?? 'postgres://fp:fp@localhost:5435/fingerprint',
  });
  const queue = new Queue('events', { connection: redis });

  // Baseline database state before flood
  const preIssuesRes = await pool.query<{ count: string }>(
    `SELECT count(*) FROM issues i JOIN projects p ON p.id = i.project_id WHERE p.slug = 'acme-web'`
  );
  const baselineIssueCount = parseInt(preIssuesRes.rows[0]?.count ?? '0', 10);

  const preDlqRes = await pool.query<{ count: string }>(
    `SELECT count(*) FROM dead_letter WHERE replayed_at IS NULL`
  );
  const baselineDlqCount = parseInt(preDlqRes.rows[0]?.count ?? '0', 10);

  const latencies: number[] = [];
  let sentTotal = 0;
  let acceptedTotal = 0;
  let droppedTotal = 0;
  let sampledTotal = 0;
  let networkErrors = 0;

  const totalBatches = Math.ceil(args.count / args.batchSize);
  const intervalMs = (args.batchSize / args.rate) * 1000;

  const tStart = performance.now();
  let lastPrint = performance.now();

  for (let b = 0; b < totalBatches; b++) {
    const batchEventsCount = Math.min(args.batchSize, args.count - sentTotal);
    const events = Array.from({ length: batchEventsCount }, (_, i) =>
      generateEvent(sentTotal + i, args)
    );

    const tBatch0 = performance.now();
    try {
      const res = await fetch(`${args.url}/ingest/${args.key}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ events }),
      });

      const batchDuration = performance.now() - tBatch0;
      latencies.push(batchDuration);

      if (res.status === 202) {
        const body: any = await res.json();
        acceptedTotal += body.accepted ?? batchEventsCount;
        droppedTotal += body.dropped ?? 0;
        if (body.sampled) sampledTotal += body.dropped ?? 0;
      } else if (res.status === 429) {
        droppedTotal += batchEventsCount;
      } else {
        networkErrors += batchEventsCount;
      }
    } catch {
      networkErrors += batchEventsCount;
    }

    sentTotal += batchEventsCount;

    // Progress display once every second
    const now = performance.now();
    if (now - lastPrint > 1000 || sentTotal >= args.count) {
      const elapsedSec = (now - tStart) / 1000;
      const currentRate = Math.round(sentTotal / elapsedSec);
      const sorted = [...latencies].sort((a, b) => a - b);
      const p50 = sorted[Math.floor(sorted.length * 0.5)]?.toFixed(1) ?? '0.0';
      process.stdout.write(
        `\r[Flood] Sent: ${sentTotal.toLocaleString()}/${args.count.toLocaleString()} (${Math.round(
          (sentTotal / args.count) * 100
        )}%) | Rate: ${currentRate}/s | Ingest p50: ${p50}ms`
      );
      lastPrint = now;
    }

    // Rate pacing
    const tBatchEnd = performance.now();
    const elapsedBatch = tBatchEnd - tBatch0;
    const delay = Math.max(0, intervalMs - elapsedBatch);
    if (delay > 0 && sentTotal < args.count) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  process.stdout.write('\n');
  const tSendEnd = performance.now();
  const sendDurationSec = (tSendEnd - tStart) / 1000;
  console.log(`✓ All ${sentTotal.toLocaleString()} events dispatched in ${sendDurationSec.toFixed(2)}s.`);

  // Wait for queue to drain
  let drainTimeSec = sendDurationSec;
  if (args.waitDrain) {
    process.stdout.write('[Drain] Waiting for BullMQ "events" queue to drain...');
    let waiting = await queue.getWaitingCount();
    let active = await queue.getActiveCount();

    while (waiting > 0 || active > 0) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      waiting = await queue.getWaitingCount();
      active = await queue.getActiveCount();
      process.stdout.write(`\r[Drain] Waiting... ${waiting} waiting, ${active} active`);
    }
    const tDrainEnd = performance.now();
    drainTimeSec = (tDrainEnd - tStart) / 1000;
    console.log(`\n✓ Queue fully drained in ${drainTimeSec.toFixed(2)}s total.`);
  }

  // Calculate ingest latency percentiles
  latencies.sort((a, b) => a - b);
  const p50 = latencies[Math.floor(latencies.length * 0.5)]?.toFixed(1) ?? '0.0';
  const p95 = latencies[Math.floor(latencies.length * 0.95)]?.toFixed(1) ?? '0.0';
  const p99 = latencies[Math.floor(latencies.length * 0.99)]?.toFixed(1) ?? '0.0';

  // Final database audit
  const postIssuesRes = await pool.query<{ count: string }>(
    `SELECT count(*) FROM issues i JOIN projects p ON p.id = i.project_id WHERE p.slug = 'acme-web'`
  );
  const finalIssueCount = parseInt(postIssuesRes.rows[0]?.count ?? '0', 10);
  const newIssuesCreated = Math.max(0, finalIssueCount - baselineIssueCount);

  const postDlqRes = await pool.query<{ count: string }>(
    `SELECT count(*) FROM dead_letter WHERE replayed_at IS NULL`
  );
  const finalDlqCount = parseInt(postDlqRes.rows[0]?.count ?? '0', 10);
  const newDlqRows = Math.max(0, finalDlqCount - baselineDlqCount);

  const throughput = Math.round(args.count / drainTimeSec);
  const dedupRatio =
    newIssuesCreated > 0
      ? `${Math.round(acceptedTotal / newIssuesCreated)}:1`
      : `${acceptedTotal}:0`;

  console.log('\n════════════════════════════════════════════════════════════════════════');
  console.log('                          FLOOD LAB VERDICT                             ');
  console.log('════════════════════════════════════════════════════════════════════════');
  console.log(`  Events Sent:       ${args.count.toLocaleString()}`);
  console.log(`  Issues Created:    ${newIssuesCreated} (Expected: ${args.unique})`);
  console.log(`  De-dup Ratio:      ${dedupRatio}`);
  console.log(`  Ingest Latency:    p50 = ${p50}ms · p95 = ${p95}ms · p99 = ${p99}ms`);
  console.log(`  Total Drain Time:  ${drainTimeSec.toFixed(2)}s (${throughput} events/s)`);
  console.log(`  DLQ Rows:          ${newDlqRows}`);
  console.log(`  Sampled Events:    ${sampledTotal.toLocaleString()}`);
  console.log(`  Dropped Events:    ${droppedTotal.toLocaleString()}`);
  if (networkErrors > 0) {
    console.log(`  Network Errors:    ${networkErrors}`);
  }
  console.log('════════════════════════════════════════════════════════════════════════\n');

  await queue.close();
  await redis.quit();
  await pool.end();
}

main().catch((err) => {
  console.error('Fatal error in flood runner:', err);
  process.exit(1);
});
