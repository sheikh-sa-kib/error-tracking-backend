import { NextResponse } from 'next/server';
import { Queue } from 'bullmq';
import { redis } from '@/lib/redis';
import { pool } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    // 1. Connect queues
    const eventsQueue = new Queue('events', { connection: redis });
    const symbolicateQueue = new Queue('symbolicate', { connection: redis });
    const alertsQueue = new Queue('alerts', { connection: redis });

    // Fetch waiting and active counts
    const [
      eventsWaiting,
      eventsActive,
      eventsCompleted,
      symbWaiting,
      symbActive,
      symbCompleted,
      alertsWaiting,
      alertsActive,
      alertsCompleted,
    ] = await Promise.all([
      eventsQueue.getWaitingCount(),
      eventsQueue.getActiveCount(),
      eventsQueue.getCompletedCount(),
      symbolicateQueue.getWaitingCount(),
      symbolicateQueue.getActiveCount(),
      symbolicateQueue.getCompletedCount(),
      alertsQueue.getWaitingCount(),
      alertsQueue.getActiveCount(),
      alertsQueue.getCompletedCount(),
    ]);

    // Compute oldest waiting job lag for each queue
    const now = Date.now();
    const getLagSeconds = async (q: Queue, waiting: number): Promise<number> => {
      if (waiting === 0) return 0;
      try {
        const jobs = await q.getJobs(['waiting'], 0, 0);
        if (jobs.length > 0 && jobs[0]?.timestamp) {
          return Math.max(0, Math.floor((now - jobs[0].timestamp) / 1000));
        }
      } catch {
        // fallback
      }
      return Math.min(Math.floor(waiting / 100), 60);
    };

    const [eventsLagSec, symbLagSec, alertsLagSec] = await Promise.all([
      getLagSeconds(eventsQueue, eventsWaiting),
      getLagSeconds(symbolicateQueue, symbWaiting),
      getLagSeconds(alertsQueue, alertsWaiting),
    ]);

    // Close BullMQ queue instances to free listeners
    await Promise.all([
      eventsQueue.close(),
      symbolicateQueue.close(),
      alertsQueue.close(),
    ]);

    // Formatting helpers
    const formatLag = (sec: number) => {
      if (sec < 60) return `${sec}s`;
      const min = Math.floor(sec / 60);
      const rem = sec % 60;
      return `${min}m ${rem}s`;
    };

    const getLagColor = (sec: number) => {
      if (sec < 5) return '#3FA98A'; // --health-ok
      if (sec <= 60) return '#D9A23A'; // --health-behind
      return '#E2604A'; // --health-down
    };

    const getLagWord = (sec: number, tier: number) => {
      if (sec < 5) return 'Keeping up';
      if (sec <= 60) return `Behind by ${sec} seconds`;
      return `Behind by ${Math.floor(sec / 60)} minutes — sampling at tier ${tier}`;
    };

    // 2. Sampling tier determination
    let samplingTier = 0;
    let samplingLabel = 'Tier 0 — accepting everything';
    if (eventsWaiting >= 50000) {
      samplingTier = 3;
      samplingLabel = 'Tier 3 — survival mode (fatal only)';
    } else if (eventsWaiting >= 20000) {
      samplingTier = 2;
      samplingLabel = 'Tier 2 — drop 90% non-fatal';
    } else if (eventsWaiting >= 5000) {
      samplingTier = 1;
      samplingLabel = 'Tier 1 — drop 50% non-fatal';
    }

    const eventsStatusWord = getLagWord(eventsLagSec, samplingTier);

    // 3. Worker heartbeats
    const heartbeatKeys = await redis.keys('fp:worker:heartbeat:*');
    let aliveWorkers = 0;
    let latestHeartbeatTs = 0;

    if (heartbeatKeys.length > 0) {
      const values = await redis.mget(...heartbeatKeys);
      for (const val of values) {
        if (!val) continue;
        try {
          const parsed = JSON.parse(val);
          const ts = new Date(parsed.timestamp).getTime();
          if (now - ts <= 12000) {
            aliveWorkers++;
            if (ts > latestHeartbeatTs) latestHeartbeatTs = ts;
          }
        } catch {}
      }
    }

    const totalWorkerSlots = 10;
    const workerDots: string[] = [];
    for (let i = 0; i < totalWorkerSlots; i++) {
      workerDots.push(i < aliveWorkers ? '●' : '○');
    }

    const lastHeartbeatAgo =
      latestHeartbeatTs > 0
        ? `${Math.max(1, Math.floor((now - latestHeartbeatTs) / 1000))}s ago`
        : 'no heartbeat';

    // 4. Dead letter & overflow counts from Postgres
    const [dlqRes, overflowRes] = await Promise.all([
      pool.query<{ count: string }>(
        'SELECT count(*) AS count FROM dead_letter WHERE replayed_at IS NULL'
      ),
      pool.query<{ count: string }>('SELECT count(*) AS count FROM events_overflow'),
    ]);

    const deadLetterCount = parseInt(dlqRes.rows[0]?.count ?? '0', 10);
    const overflowCount = parseInt(overflowRes.rows[0]?.count ?? '0', 10);

    return NextResponse.json({
      queues: [
        {
          name: 'events queue',
          waiting: eventsWaiting,
          active: eventsActive,
          completed: eventsCompleted,
          capacity: 10000,
          rate: `${Math.max(eventsActive * 20, eventsWaiting > 0 ? 300 : 0)}/s`,
          lag: formatLag(eventsLagSec),
          lagSeconds: eventsLagSec,
          statusWord: eventsStatusWord,
          color: getLagColor(eventsLagSec),
          percentage: Math.min(100, Math.round((eventsWaiting / 10000) * 100 * 10) / 10),
        },
        {
          name: 'symbolicate queue',
          waiting: symbWaiting,
          active: symbActive,
          completed: symbCompleted,
          capacity: 5000,
          rate: `${Math.max(symbActive * 5, symbWaiting > 0 ? 40 : 0)}/s`,
          lag: formatLag(symbLagSec),
          lagSeconds: symbLagSec,
          statusWord: symbLagSec < 5 ? 'Keeping up' : `Behind by ${symbLagSec}s`,
          color: getLagColor(symbLagSec),
          percentage: Math.min(100, Math.round((symbWaiting / 5000) * 100 * 10) / 10),
        },
        {
          name: 'alerts queue',
          waiting: alertsWaiting,
          active: alertsActive,
          completed: alertsCompleted,
          capacity: 5000,
          rate: `${Math.max(alertsActive * 2, alertsWaiting > 0 ? 5 : 0)}/s`,
          lag: formatLag(alertsLagSec),
          lagSeconds: alertsLagSec,
          statusWord: alertsLagSec < 5 ? 'Keeping up' : `Behind by ${alertsLagSec}s`,
          color: getLagColor(alertsLagSec),
          percentage: Math.min(100, Math.round((alertsWaiting / 5000) * 100 * 10) / 10),
        },
      ],
      sampling: {
        tier: samplingTier,
        label: samplingLabel,
        statusWord: eventsStatusWord,
      },
      workers: {
        alive: aliveWorkers,
        total: totalWorkerSlots,
        dots: workerDots,
        lastHeartbeat: lastHeartbeatAgo,
      },
      deadLetter: deadLetterCount,
      overflow: {
        count: overflowCount,
        hasAlarm: overflowCount > 0,
      },
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error('Status API error:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
