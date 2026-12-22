// ─── Fastify Ingest JSON Schema ───
// Compiled at server boot (not Zod on the hot path).
// Validates envelope v1 wire format.

export const ingestRouteSchema = {
  params: {
    type: 'object',
    required: ['key'],
    properties: {
      key: { type: 'string', minLength: 1 },
    },
  },
  body: {
    type: 'object',
    required: ['sdk', 'events'],
    properties: {
      sdk: {
        type: 'object',
        required: ['name', 'version'],
        properties: {
          name: {
            type: 'string',
            pattern: '^fingerprint\\.',
          },
          version: { type: 'string' },
        },
      },
      sentAt: { type: 'string' },
      events: {
        type: 'array',
        minItems: 1,
        maxItems: 20,
        items: {
          type: 'object',
          required: ['eventId', 'timestamp', 'level'],
          properties: {
            eventId: { type: 'string', format: 'uuid' }, // stored as events.id (uuid)
            timestamp: { type: 'string' },
            level: {
              type: 'string',
              enum: ['fatal', 'error', 'warning', 'info', 'debug'],
            },
            release: { type: ['string', 'null'] },
            environment: { type: ['string', 'null'] },
            exception: {
              type: ['object', 'null'],
              properties: {
                type: { type: 'string' },
                value: { type: ['string', 'null'] },
                frames: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      filename: { type: ['string', 'null'] },
                      function: { type: ['string', 'null'] },
                      lineno: { type: ['number', 'null'] },
                      colno: { type: ['number', 'null'] },
                      inApp: { type: 'boolean' },
                    },
                  },
                },
              },
            },
            message: { type: ['string', 'null'] },
            user: {
              type: ['object', 'null'],
              properties: {
                id: { type: 'string' },
                email: { type: 'string' },
                username: { type: 'string' },
              },
            },
            tags: { type: ['object', 'null'] },
            contexts: { type: ['object', 'null'] },
            breadcrumbs: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  ts: { type: 'string' },
                  timestamp: { type: 'string' },
                  category: { type: 'string' },
                  message: { type: 'string' },
                  level: { type: 'string' },
                  data: { type: 'object' },
                },
              },
            },
            request: {
              type: ['object', 'null'],
              properties: {
                url: { type: 'string' },
                method: { type: 'string' },
                headers: { type: 'object' },
              },
            },
            fingerprintOverride: {
              type: ['array', 'null'],
              items: { type: 'string' },
            },
            repeat_count: { type: 'number' },
          },
        },
      },
    },
  },
} as const;

export interface IngestEnvelope {
  sdk: {
    name: string;
    version: string;
  };
  sentAt?: string;
  events: IngestEvent[];
}

export interface IngestEvent {
  eventId: string;
  timestamp: string;
  level: 'fatal' | 'error' | 'warning' | 'info' | 'debug';
  release?: string | null;
  environment?: string | null;
  exception?: {
    type: string;
    value?: string | null;
    frames?: Array<{
      filename?: string | null;
      function?: string | null;
      lineno?: number | null;
      colno?: number | null;
      inApp?: boolean;
    }>;
  } | null;
  message?: string | null;
  user?: {
    id?: string;
    email?: string;
    username?: string;
  } | null;
  tags?: Record<string, any> | null;
  contexts?: Record<string, any> | null;
  breadcrumbs?: any[];
  request?: {
    url?: string;
    method?: string;
    headers?: Record<string, string>;
  } | null;
  fingerprintOverride?: string[] | null;
  repeat_count?: number;
}
