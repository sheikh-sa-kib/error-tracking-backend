import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fork } from 'node:child_process';
import * as http from 'node:http';
import * as path from 'node:path';
import * as fs from 'node:fs';
import {
  init,
  captureException,
  captureMessage,
  setUser,
  setTag,
  addBreadcrumb,
  flush,
  close,
  errorHandler,
  scrubRequest,
} from '../src/index.js';
import { uninstallProcessHandlersForTesting } from '../src/handlers.js';

describe('@fingerprint/node', () => {
  const DSN = 'http://localhost:4200/ingest/fp_live_node_test_key_123';

  beforeEach(() => {
    uninstallProcessHandlersForTesting();
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    await close();
  });

  describe('T7.1: Public API & Process Handlers', () => {
    it('initializes and captures exception with Node context and breadcrumbs', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ accepted: 1 }), { status: 202 })
      );

      init({
        dsn: DSN,
        release: 'backend@2.1.0',
        environment: 'staging',
      });

      setUser({ id: 'srv_1', username: 'worker-node-1' });
      setTag('region', 'us-east-1');
      addBreadcrumb({ category: 'db', message: 'Connected to postgres' });

      const err = new Error('Database connection reset');
      const id = captureException(err);

      expect(id).toBeDefined();
      expect(typeof id).toBe('string');

      await flush();

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const callArgs = fetchSpy.mock.calls[0];
      const body = JSON.parse(callArgs[1]?.body as string);

      expect(body.sdk.name).toBe('fingerprint.node');
      expect(body.events).toHaveLength(1);
      const evt = body.events[0];
      expect(evt.eventId).toBe(id);
      expect(evt.level).toBe('error');
      expect(evt.release).toBe('backend@2.1.0');
      expect(evt.environment).toBe('staging');
      expect(evt.exception.type).toBe('Error');
      expect(evt.exception.value).toBe('Database connection reset');
      expect(evt.contexts.node.version).toBe(process.version);
      expect(evt.breadcrumbs[0].message).toBe('Connected to postgres');
      expect(evt.tags.region).toBe('us-east-1');
    });

    it('captures message with custom level', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ accepted: 1 }), { status: 202 })
      );

      init({ dsn: DSN });
      captureMessage('Cache warm-up finished', 'info');
      await flush();

      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const body = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string);
      expect(body.events[0].message).toBe('Cache warm-up finished');
      expect(body.events[0].level).toBe('info');
    });
  });

  describe('T7.3: Request Scrubbing', () => {
    it('strips cookies, authorization headers, passwords, and sensitive query params', () => {
      const mockReq = {
        method: 'POST',
        originalUrl: '/api/v1/auth/login?password=supersecret&token=abc12345&lang=en',
        headers: {
          'host': 'api.example.com',
          'user-agent': 'curl/7.68.0',
          'cookie': 'session=secret_session_token; theme=dark',
          'set-cookie': 'id=123',
          'authorization': 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
          'x-api-key': 'fp_live_secret_key',
          'custom-token': 'token_xyz',
          'x-request-id': 'req_999',
        },
      };

      const scrubbed = scrubRequest(mockReq);

      // Method normalized
      expect(scrubbed.method).toBe('POST');

      // Sensitive query params scrubbed
      expect(scrubbed.url).not.toContain('supersecret');
      expect(scrubbed.url).not.toContain('abc12345');
      expect(scrubbed.url).toContain('password=[SCRUBBED]');
      expect(scrubbed.url).toContain('token=[SCRUBBED]');
      expect(scrubbed.url).toContain('lang=en');

      // Cookies removed
      expect(scrubbed.headers?.['cookie']).toBeUndefined();
      expect(scrubbed.headers?.['set-cookie']).toBeUndefined();

      // Auth & token headers removed
      expect(scrubbed.headers?.['authorization']).toBeUndefined();
      expect(scrubbed.headers?.['x-api-key']).toBeUndefined();
      expect(scrubbed.headers?.['custom-token']).toBeUndefined();

      // Safe headers preserved
      expect(scrubbed.headers?.['host']).toBe('api.example.com');
      expect(scrubbed.headers?.['user-agent']).toBe('curl/7.68.0');
      expect(scrubbed.headers?.['x-request-id']).toBe('req_999');
    });

    it('respects opt-in flags for allowCookies and allowAuthHeaders', () => {
      const mockReq = {
        method: 'GET',
        url: '/profile',
        headers: {
          cookie: 'session=abc',
          authorization: 'Bearer 123',
        },
      };

      const scrubbed = scrubRequest(mockReq, {
        allowCookies: true,
        allowAuthHeaders: true,
      });

      expect(scrubbed.headers?.['cookie']).toBe('session=abc');
      expect(scrubbed.headers?.['authorization']).toBe('Bearer 123');
    });
  });

  describe('T7.2: Express Error Handler Middleware', () => {
    it('captures the error and calls next(err) without ending response', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ accepted: 1 }), { status: 202 })
      );

      init({ dsn: DSN });

      const mw = errorHandler();

      const testError = new Error('Route crashed in payment controller');
      const req = {
        method: 'POST',
        url: '/checkout',
        headers: {
          authorization: 'Bearer secret_token',
          'content-type': 'application/json',
        },
      };
      const res = {
        status: vi.fn().mockReturnThis(),
        send: vi.fn(),
        json: vi.fn(),
        end: vi.fn(),
      };
      const next = vi.fn();

      // Invoke Express middleware
      mw(testError, req, res, next);

      // Must call next(testError)
      expect(next).toHaveBeenCalledTimes(1);
      expect(next).toHaveBeenCalledWith(testError);

      // Must NEVER end response or set status
      expect(res.status).not.toHaveBeenCalled();
      expect(res.send).not.toHaveBeenCalled();
      expect(res.json).not.toHaveBeenCalled();
      expect(res.end).not.toHaveBeenCalled();

      // Flush and check captured error payload
      await flush();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const body = JSON.parse(fetchSpy.mock.calls[0][1]?.body as string);
      const event = body.events[0];
      expect(event.exception.value).toBe('Route crashed in payment controller');
      expect(event.request.url).toBe('/checkout');
      expect(event.request.method).toBe('POST');
      expect(event.request.headers['authorization']).toBeUndefined();
      expect(event.request.headers['content-type']).toBe('application/json');
    });
  });

  describe('T7.4: Crashing Child Process Integration Test', () => {
    it('a deliberately crashing child process reports its crash and exits non-zero (1)', async () => {
      // 1. Create a local mock HTTP server to capture the child process's report
      let receivedEnvelope: any = null;
      const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => {
          body += chunk;
        });
        req.on('end', () => {
          try {
            receivedEnvelope = JSON.parse(body);
          } catch {
            // ignore
          }
          res.writeHead(202, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ accepted: 1 }));
        });
      });

      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const address = server.address() as any;
      const port = address.port;
      const childDsn = `http://127.0.0.1:${port}/ingest/fp_live_child_test`;

      // 2. Script for the child process
      const childScriptPath = path.join(__dirname, 'fixtures', 'crashing-child.cjs');
      fs.mkdirSync(path.dirname(childScriptPath), { recursive: true });

      const distPath = path.resolve(__dirname, '../dist/index.cjs');
      const childScript = `
        const { init } = require(${JSON.stringify(distPath)});

        init({
          dsn: ${JSON.stringify(childDsn)},
          release: 'child-proc@1.0.0',
          debug: false
        });

        // Deliberate uncaught fatal exception
        setTimeout(() => {
          throw new Error('Fatal crash in child process worker thread');
        }, 50);
      `;
      fs.writeFileSync(childScriptPath, childScript);

      // 3. Fork child process and wait for it to exit
      const exitCodePromise = new Promise<{ code: number | null; signal: string | null }>(
        (resolve) => {
          const child = fork(childScriptPath, [], { stdio: 'pipe' });
          child.on('exit', (code, signal) => {
            resolve({ code, signal });
          });
        }
      );

      const result = await exitCodePromise;
      server.close();
      try {
        fs.unlinkSync(childScriptPath);
      } catch {
        // ignore
      }

      // T7.4 Assertion 1: Child process exited with non-zero code 1
      expect(result.code).toBe(1);

      // T7.4 Assertion 2: Report was successfully received before exit
      expect(receivedEnvelope).not.toBeNull();
      expect(receivedEnvelope.sdk.name).toBe('fingerprint.node');
      expect(receivedEnvelope.events).toHaveLength(1);
      const event = receivedEnvelope.events[0];
      expect(event.level).toBe('fatal');
      expect(event.exception.value).toBe('Fatal crash in child process worker thread');
      expect(event.release).toBe('child-proc@1.0.0');
    });
  });
});
