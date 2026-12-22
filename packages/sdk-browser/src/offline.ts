// ─── Offline Storage Buffer (T6.4) ───
// ≤50 events in localStorage, 24h TTL, oldest-dropped with counter.
// Safely handles localStorage disabled, unavailable, or quota exceeded.

import type { BrowserEvent } from './types.js';

const STORAGE_KEY = '__fingerprint_offline_v1__';
const MAX_OFFLINE_EVENTS = 50;
const TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

interface StoredOfflinePayload {
  events: Array<{
    event: BrowserEvent;
    storedAt: number;
  }>;
  droppedCount: number;
}

function getStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    const testKey = '__fp_test__';
    window.localStorage.setItem(testKey, '1');
    window.localStorage.removeItem(testKey);
    return window.localStorage;
  } catch {
    return null;
  }
}

export function saveOfflineEvents(eventsToStore: BrowserEvent[]): void {
  if (!eventsToStore || eventsToStore.length === 0) return;
  const storage = getStorage();
  if (!storage) return;

  try {
    const now = Date.now();
    let currentPayload: StoredOfflinePayload = { events: [], droppedCount: 0 };

    const raw = storage.getItem(STORAGE_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as StoredOfflinePayload;
        if (Array.isArray(parsed.events)) {
          // Filter out expired events
          currentPayload.events = parsed.events.filter(
            (item) => item && typeof item.storedAt === 'number' && now - item.storedAt <= TTL_MS
          );
          currentPayload.droppedCount = Number(parsed.droppedCount || 0);
        }
      } catch {
        // Corrupted JSON - start fresh
        currentPayload = { events: [], droppedCount: 0 };
      }
    }

    // Append new events
    for (const evt of eventsToStore) {
      currentPayload.events.push({
        event: evt,
        storedAt: now,
      });
    }

    // Enforce max 50 events limit
    if (currentPayload.events.length > MAX_OFFLINE_EVENTS) {
      const excess = currentPayload.events.length - MAX_OFFLINE_EVENTS;
      currentPayload.droppedCount += excess;
      currentPayload.events = currentPayload.events.slice(excess);
    }

    // Attempt to write back
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(currentPayload));
    } catch {
      // Quota exceeded: trim to 10 events and try once more
      currentPayload.droppedCount += Math.max(0, currentPayload.events.length - 10);
      currentPayload.events = currentPayload.events.slice(-10);
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify(currentPayload));
      } catch {
        // Still failing: clear key
        storage.removeItem(STORAGE_KEY);
      }
    }
  } catch {
    // Top-level guard: never throw
  }
}

export function loadAndClearOfflineEvents(): {
  events: BrowserEvent[];
  droppedCount: number;
} {
  const storage = getStorage();
  if (!storage) return { events: [], droppedCount: 0 };

  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return { events: [], droppedCount: 0 };

    storage.removeItem(STORAGE_KEY);
    const parsed = JSON.parse(raw) as StoredOfflinePayload;
    const now = Date.now();

    if (!Array.isArray(parsed.events)) {
      return { events: [], droppedCount: Number(parsed.droppedCount || 0) };
    }

    const validEvents = parsed.events
      .filter((item) => item && typeof item.storedAt === 'number' && now - item.storedAt <= TTL_MS)
      .map((item) => item.event);

    return {
      events: validEvents,
      droppedCount: Number(parsed.droppedCount || 0),
    };
  } catch {
    return { events: [], droppedCount: 0 };
  }
}
