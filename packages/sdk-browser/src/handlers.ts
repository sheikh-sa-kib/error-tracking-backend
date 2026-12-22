// ─── Browser Instrumentation Handlers (T6.2, AppFlow §6) ───
// Idempotent listeners for window.onerror, unhandledrejection, fetch, XHR,
// click breadcrumbs, history/navigation, and console.

import { captureException, captureMessage, addBreadcrumb } from './index.js';
import type { BrowserSdkOptions } from './types.js';

let isInstalled = false;
let currentEndpoint = '';
let currentOptions: BrowserSdkOptions = { dsn: '' };

export function installHandlers(options: BrowserSdkOptions, ingestEndpoint: string): void {
  currentOptions = options;
  currentEndpoint = ingestEndpoint;

  if (isInstalled) return;
  if (typeof window === 'undefined') return;

  isInstalled = true;

  installErrorHandler();
  installRejectionHandler();
  installFetchInstrumentation();
  installXhrInstrumentation();
  installClickInstrumentation();
  installHistoryInstrumentation();
  installConsoleInstrumentation();
}

// 1. window.onerror
function installErrorHandler(): void {
  const originalOnError = window.onerror;

  window.onerror = function (
    event: Event | string,
    source?: string,
    lineno?: number,
    colno?: number,
    error?: Error
  ) {
    try {
      // Don't capture errors from the SDK source itself
      if (
        source &&
        (source.includes('@fingerprint/browser/src') ||
          source.includes('/packages/sdk-browser/src/'))
      ) {
        return false;
      }

      if (error) {
        captureException(error);
      } else {
        const msg = typeof event === 'string' ? event : 'Script error.';
        captureException(new Error(msg), {
          exception: {
            type: 'Error',
            value: msg,
            frames: source
              ? [
                  {
                    filename: source,
                    lineno: lineno ?? null,
                    colno: colno ?? null,
                    function: '?',
                    inApp: true,
                  },
                ]
              : [],
          },
        });
      }
    } catch {
      // Safe guard
    }

    if (typeof originalOnError === 'function') {
      return originalOnError.apply(this, arguments as any);
    }
    return false;
  };
}

// 2. window.onunhandledrejection
function installRejectionHandler(): void {
  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    try {
      const reason = event.reason;
      if (reason instanceof Error) {
        captureException(reason);
      } else if (typeof reason === 'string') {
        captureException(new Error(reason));
      } else {
        captureException(
          new Error(reason ? JSON.stringify(reason) : 'Unhandled promise rejection')
        );
      }
    } catch {
      // Safe guard
    }
  });
}

// 3. fetch instrumentation
function installFetchInstrumentation(): void {
  if (typeof window.fetch !== 'function') return;

  const originalFetch = window.fetch;
  window.fetch = async function (input: RequestInfo | URL, init?: RequestInit) {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method || (typeof input !== 'string' && 'method' in input ? input.method : 'GET');

    const isIngestUrl =
      (currentEndpoint && url.includes(currentEndpoint)) || url.includes('/ingest/');

    const startTime = Date.now();
    try {
      const response = await originalFetch.apply(this, arguments as any);
      if (!isIngestUrl) {
        const duration = Date.now() - startTime;
        addBreadcrumb({
          ts: new Date().toISOString(),
          category: 'http',
          message: `${method.toUpperCase()} ${url} [${response.status}]`,
          level: response.status >= 400 ? 'warning' : 'info',
          data: {
            url,
            method: method.toUpperCase(),
            status: response.status,
            durationMs: duration,
          },
        });
      }
      return response;
    } catch (err) {
      if (!isIngestUrl) {
        addBreadcrumb({
          ts: new Date().toISOString(),
          category: 'http',
          message: `${method.toUpperCase()} ${url} [failed]`,
          level: 'error',
          data: { url, method: method.toUpperCase(), error: String(err) },
        });
      }
      throw err;
    }
  };
}

// 4. XHR instrumentation
function installXhrInstrumentation(): void {
  if (typeof XMLHttpRequest === 'undefined') return;

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method: string, url: string | URL) {
    const urlStr = typeof url === 'string' ? url : url.href;
    (this as any).__fp_xhr = {
      method: method.toUpperCase(),
      url: urlStr,
    };
    return originalOpen.apply(this, arguments as any);
  };

  XMLHttpRequest.prototype.send = function () {
    const xhrData = (this as any).__fp_xhr;
    if (
      xhrData &&
      (!currentEndpoint || !xhrData.url.includes(currentEndpoint)) &&
      !xhrData.url.includes('/ingest/')
    ) {
      this.addEventListener('loadend', () => {
        try {
          addBreadcrumb({
            ts: new Date().toISOString(),
            category: 'http',
            message: `${xhrData.method} ${xhrData.url} [${this.status}]`,
            level: this.status >= 400 ? 'warning' : 'info',
            data: {
              url: xhrData.url,
              method: xhrData.method,
              status: this.status,
            },
          });
        } catch {
          // Safe guard
        }
      });
    }
    return originalSend.apply(this, arguments as any);
  };
}

// 5. Click capture
function installClickInstrumentation(): void {
  document.addEventListener(
    'click',
    (event: MouseEvent) => {
      try {
        const target = event.target as HTMLElement | null;
        if (!target) return;

        const tag = target.tagName ? target.tagName.toLowerCase() : 'element';
        const id = target.id ? `#${target.id}` : '';
        const cls =
          target.className && typeof target.className === 'string'
            ? `.${target.className.trim().split(/\s+/).slice(0, 2).join('.')}`
            : '';
        const text = (target.textContent || '').trim().slice(0, 30);
        const selector = `${tag}${id}${cls}${text ? ` "${text}"` : ''}`;

        addBreadcrumb({
          ts: new Date().toISOString(),
          category: 'ui.click',
          message: selector,
          level: 'info',
        });
      } catch {
        // Safe guard
      }
    },
    true
  );
}

// 6. Navigation / History
function installHistoryInstrumentation(): void {
  const recordNav = (from: string, to: string) => {
    addBreadcrumb({
      ts: new Date().toISOString(),
      category: 'navigation',
      message: `Navigated from ${from} to ${to}`,
      level: 'info',
      data: { from, to },
    });
  };

  const originalPushState = history.pushState;
  history.pushState = function (_state: any, _title: string, url?: string | URL | null) {
    try {
      const from = window.location.pathname + window.location.search;
      const to = url ? String(url) : from;
      recordNav(from, to);
    } catch {
      // Safe guard
    }
    return originalPushState.apply(this, arguments as any);
  };

  window.addEventListener('popstate', () => {
    try {
      recordNav('', window.location.pathname + window.location.search);
    } catch {
      // Safe guard
    }
  });
}

// 7. Console instrumentation
function installConsoleInstrumentation(): void {
  if (typeof console === 'undefined') return;

  const originalConsoleError = console.error;
  console.error = function (...args: any[]) {
    try {
      const msg = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
      addBreadcrumb({
        ts: new Date().toISOString(),
        category: 'console',
        message: msg.slice(0, 500),
        level: 'error',
      });

      if (currentOptions.captureConsoleErrors) {
        captureMessage(msg, 'error');
      }
    } catch {
      // Safe guard
    }
    return originalConsoleError.apply(this, args);
  };
}

export function resetHandlersForTesting(): void {
  isInstalled = false;
}
