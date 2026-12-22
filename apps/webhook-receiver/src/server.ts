// ─── Webhook Receiver (T9.5) ───
// Local alert sink with HMAC-SHA256 signature verification.
// Logs and stores received alerts so you can see verification succeed and fail.

import fastify, { FastifyInstance } from 'fastify';
import * as crypto from 'node:crypto';
import dotenv from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Load the repo-root .env by path: npm workspace scripts run with cwd = this app's folder,
// where there is no .env, so a cwd-relative load silently fell back to the defaults.
dotenv.config({ path: resolve(dirname(fileURLToPath(import.meta.url)), '../../../.env') });
dotenv.config({ path: resolve(process.cwd(), '.env') });
dotenv.config();

export interface ReceivedDelivery {
  id: string;
  deliveryId: string | null;
  event: string | null;
  signature: string | null;
  valid: boolean;
  payload: any;
  receivedAt: string;
}

const deliveries: ReceivedDelivery[] = [];
// No default: a well-known secret would let anyone forge "verified" alert deliveries
const SECRET = process.env['WEBHOOK_SIGNING_SECRET'] ?? '';
if (!SECRET) throw new Error('WEBHOOK_SIGNING_SECRET is required (see .env.example)');

export function buildWebhookReceiver(): FastifyInstance {
  const app = fastify({
    logger: false,
  });

  // Keep raw body for HMAC verification
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    (req as any).rawBody = body;
    try {
      const json = JSON.parse(body.toString('utf-8'));
      done(null, json);
    } catch (err: any) {
      done(err, undefined);
    }
  });

  app.get('/healthz', async () => ({ status: 'ok' }));

  app.get('/deliveries', async () => deliveries);

  app.delete('/deliveries', async () => {
    deliveries.length = 0;
    return { status: 'cleared' };
  });

  app.post('/webhook', async (req, reply) => {
    const rawBody = (req as any).rawBody as Buffer;
    const sigHeader = req.headers['x-fingerprint-signature'] as string | undefined;
    const eventHeader = req.headers['x-fingerprint-event'] as string | undefined;
    const deliveryHeader = req.headers['x-fingerprint-delivery'] as string | undefined;

    let valid = false;
    if (sigHeader && rawBody) {
      const parts = sigHeader.split('=');
      const signatureHash = parts.length === 2 ? parts[1] : parts[0];
      const expectedHash = crypto
        .createHmac('sha256', SECRET)
        .update(rawBody)
        .digest('hex');

      try {
        const sigBuf = Buffer.from(signatureHash || '', 'hex');
        const expBuf = Buffer.from(expectedHash, 'hex');
        if (sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf)) {
          valid = true;
        }
      } catch {
        valid = false;
      }
    }

    const delivery: ReceivedDelivery = {
      id: crypto.randomUUID(),
      deliveryId: deliveryHeader || null,
      event: eventHeader || null,
      signature: sigHeader || null,
      valid,
      payload: req.body,
      receivedAt: new Date().toISOString(),
    };

    deliveries.push(delivery);

    if (!valid) {
      console.warn('[WebhookReceiver] Rejected delivery: invalid HMAC signature');
      return reply.status(401).send({ error: 'INVALID_SIGNATURE', valid: false });
    }

    return reply.status(200).send({ status: 'ok', valid: true });
  });

  // Simulated failure endpoints for testing T9.4
  app.post('/webhook/simulate-410', async (_req, reply) => {
    return reply.status(410).send({ error: 'Endpoint gone' });
  });

  app.post('/webhook/simulate-500', async (_req, reply) => {
    return reply.status(500).send({ error: 'Server error' });
  });

  return app;
}

if (process.argv[1] && process.argv[1].endsWith('server.ts')) {
  const port = parseInt(process.env['WEBHOOK_RECEIVER_PORT'] ?? '4300', 10);
  const server = buildWebhookReceiver();
  server.listen({ port, host: '0.0.0.0' }, (err, address) => {
    if (err) {
      console.error('[WebhookReceiver] Failed to start:', err);
      process.exit(1);
    }
    console.log(`[WebhookReceiver] Listening at ${address}`);
  });
}
