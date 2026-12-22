// ─── Fastify Ingest App ───
// The latency-critical ingest path.
// Touches Redis only; never writes to Postgres. Everything expensive happens behind the queue.

import fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import compress from '@fastify/compress';
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import { Queue } from 'bullmq';
import { ingestRouteSchema, type IngestEnvelope } from './schema.js';
import { resolveProject } from './project-resolver.js';
import { RateLimiter } from './rate-limiter.js';
import { SamplingEngine } from './sampling.js';
import { IngestMetrics } from './metrics.js';
import { config } from './config.js';
import { trackMinuteStat, trackKeyUsage } from './minute-tracker.js';

export interface AppDependencies {
  redis: Redis;
  pool: Pool;
  queue?: Queue;
  rateLimiter?: RateLimiter;
  samplingEngine?: SamplingEngine;
  metrics?: IngestMetrics;
}

export function buildApp(deps: AppDependencies): FastifyInstance {
  const app = fastify({
    bodyLimit: config.maxBodyBytes, // 200KB limit
    logger: false,
  });

  // Enable CORS
  app.register(cors, { origin: true });

  // Enable gzip decompression & compression
  app.register(compress, { global: true });

  const metrics = deps.metrics ?? new IngestMetrics();
  const rateLimiter = deps.rateLimiter ?? new RateLimiter(deps.redis);
  const queue =
    deps.queue ??
    new Queue('events', {
      connection: deps.redis,
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: { age: 3600, count: 500 },
        removeOnFail: false,
      },
    });

  const samplingEngine =
    deps.samplingEngine ??
    new SamplingEngine(
      queue,
      config.samplingTier1Depth,
      config.samplingTier2Depth,
      config.samplingTier3Depth
    );
  samplingEngine.start();

  // Custom Error Handler for standardized error envelope
  app.setErrorHandler((error: any, _req, reply) => {
    // 400: Schema validation failed
    if (error.validation) {
      metrics.recordRequest(400);
      metrics.recordDroppedEvents('invalid', 1);
      return reply.code(400).send({
        error: {
          code: 'ENVELOPE_INVALID',
          message: error.message,
          details: error.validation,
        },
      });
    }

    // 413: Body too large (> 200KB)
    if (error.statusCode === 413 || error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      metrics.recordRequest(413);
      return reply.code(413).send({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Payload exceeds 200KB limit',
        },
      });
    }

    // Default error
    const statusCode = error.statusCode ?? 500;
    metrics.recordRequest(statusCode);
    return reply.code(statusCode).send({
      error: {
        code: error.code ?? 'INTERNAL_SERVER_ERROR',
        message: error.message,
      },
    });
  });

  // ─── Liveness Check ───
  app.get('/healthz', async (_req, reply) => {
    return reply.code(200).send({ status: 'ok' });
  });

  // ─── Readiness Check ───
  app.get('/readyz', async (_req, reply) => {
    try {
      const pong = await deps.redis.ping();
      if (pong === 'PONG') {
        return reply.code(200).send({ status: 'ready', redis: 'connected' });
      }
      return reply.code(503).send({ status: 'not ready', error: 'Redis ping unexpected response' });
    } catch {
      return reply.code(503).send({ status: 'not ready', error: 'Redis unreachable' });
    }
  });

  // ─── Prometheus Metrics ───
  app.get('/metrics', async (_req, reply) => {
    // Internal counters: not for the public internet
    if (process.env['NODE_ENV'] === 'production') return reply.code(404).send();
    reply.header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    return reply.send(metrics.toPrometheusText());
  });

  // ─── The Hot Path: Ingest Endpoint ───
  app.post<{ Params: { key: string }; Body: IngestEnvelope }>(
    '/ingest/:key',
    { schema: ingestRouteSchema },
    async (req, reply) => {
      const t0 = process.hrtime.bigint();

      // Check Redis connectivity early
      if (deps.redis.status !== 'ready' && deps.redis.status !== 'connect') {
        try {
          await deps.redis.ping();
        } catch {
          metrics.recordRequest(503);
          return reply.code(503).send({
            error: {
              code: 'SERVICE_UNAVAILABLE',
              message: 'Redis storage unreachable',
            },
          });
        }
      }

      // 1. key → project. Redis GET, 60s TTL. On miss, ONE Postgres query, then cache.
      const project = await resolveProject(req.params.key, deps.redis, deps.pool);
      if (!project) {
        metrics.recordRequest(401);
        return reply.code(401).send({
          error: {
            code: 'INVALID_KEY',
            message: 'Invalid or expired project ingest key',
          },
        });
      }

      // 2. Rate limit: Redis token bucket per project.
      const eventCount = req.body.events.length;
      const allowed = await rateLimiter.take(
        project.id,
        eventCount,
        project.event_quota_per_min || config.defaultRatePerMin
      );

      if (!allowed) {
        metrics.recordRequest(429);
        metrics.recordDroppedEvents('rate_limit', eventCount);
        trackMinuteStat(deps.redis, project.id, 'dropped_rate_limit', eventCount).catch(() => {});
        return reply
          .code(429)
          .header('Retry-After', '5')
          .send({
            error: {
              code: 'RATE_LIMITED',
              message: 'Event quota per minute exceeded',
            },
          });
      }

      // 3. Backpressure & Sampling: if queue depth is high, shed non-fatal load.
      const decision = samplingEngine.decide(project.id, req.body.events);
      if (decision.dropped.length > 0) {
        metrics.recordDroppedEvents('sampling', decision.dropped.length);
        trackMinuteStat(deps.redis, project.id, 'dropped_sampling', decision.dropped.length).catch(() => {});
      }

      // 4. Enqueue. ONE queue.addBulk call with jobId: eventId for idempotency.
      const receivedAt = new Date().toISOString();
      try {
        if (decision.keep.length > 0) {
          const jobs = decision.keep.map((e) => ({
            name: 'process-event',
            data: {
              projectId: project.id,
              event: e,
              receivedAt,
            },
            opts: {
              jobId: e.eventId, // Idempotency: duplicate eventId in flight is ignored
              attempts: 5,
              backoff: { type: 'exponential' as const, delay: 1000 },
              removeOnComplete: { age: 3600, count: 500 },
              removeOnFail: false,
            },
          }));

          await queue.addBulk(jobs);
          metrics.recordAcceptedEvents(decision.keep.length);
          trackMinuteStat(deps.redis, project.id, 'accepted', decision.keep.length).catch(() => {});
          trackKeyUsage(deps.redis, req.params.key, decision.keep.length).catch(() => {});
        }
      } catch (err) {
        console.error('Queue addBulk error in ingest:', err);
        metrics.recordRequest(503);
        return reply.code(503).send({
          error: {
            code: 'SERVICE_UNAVAILABLE',
            message: 'Failed to enqueue events into Redis',
          },
        });
      }

      // Record latency and request status
      const latencyMs = Number(process.hrtime.bigint() - t0) / 1e6;
      metrics.recordLatency(latencyMs);
      metrics.recordRequest(202);

      return reply.code(202).send({
        accepted: decision.keep.length,
        dropped: decision.dropped.length,
        sampled: decision.sampled,
        eventIds: decision.keep.map((e) => e.eventId),
      });
    }
  );

  return app;
}
