export const PERF_TRACE_CAPACITY = 100;
const KEYSTROKE_SAMPLE_EVERY = 10;
const KEYSTROKE_SLOW_MS = 16;

export type PerfTraceMetaValue = string | number | boolean | null;

export interface PerfTraceEvent {
  seq: number;
  name: string;
  at: string;
  tMs: number;
  durationMs?: number;
  meta?: Record<string, PerfTraceMetaValue>;
}

const FORBIDDEN_META_KEY_RE =
  /content|html|body|title|scripture|verse|passage|preacher|token|email|password|secret/i;

const buffer: Array<PerfTraceEvent | undefined> = new Array(PERF_TRACE_CAPACITY);
let writeIndex = 0;
let eventCount = 0;
let nextSeq = 1;
let originPerfMs = nowMs();
let keystrokeCounter = 0;
let longTaskObserverInitialized = false;
let longTaskObserver: PerformanceObserver | null = null;
let noteOpenTapPerfMs: number | null = null;

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function sanitizeMeta(
  raw?: Record<string, unknown>,
): Record<string, PerfTraceMetaValue> | undefined {
  if (!raw) return undefined;
  let hasAny = false;
  const clean: Record<string, PerfTraceMetaValue> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined) continue;
    // Hard privacy/ESV guard: never record content/title/scripture/token fields in trace metadata
    if (FORBIDDEN_META_KEY_RE.test(k) && !/(Length|Bytes|Count|Size|Ms)$/i.test(k)) {
      continue;
    }
    if (typeof v === 'number') {
      if (Number.isFinite(v)) {
        clean[k] = round1(v);
        hasAny = true;
      }
    } else if (typeof v === 'boolean' || v === null) {
      clean[k] = v;
      hasAny = true;
    } else if (typeof v === 'string') {
      clean[k] = v.length > 64 ? `${v.slice(0, 61)}...` : v;
      hasAny = true;
    }
  }
  return hasAny ? clean : undefined;
}

/**
 * Records a lightweight timing event in the fixed-size in-memory ring buffer.
 * Zero note content, titles, scripture text, or auth tokens are ever stored.
 */
export function recordTrace(
  name: string,
  options?: {
    durationMs?: number;
    meta?: Record<string, unknown>;
  },
): PerfTraceEvent {
  const perfNow = nowMs();
  const event: PerfTraceEvent = {
    seq: nextSeq++,
    name,
    at: new Date().toISOString(),
    tMs: round1(Math.max(0, perfNow - originPerfMs)),
    ...(options?.durationMs !== undefined && Number.isFinite(options.durationMs)
      ? { durationMs: round1(Math.max(0, options.durationMs)) }
      : {}),
    ...(options?.meta ? { meta: sanitizeMeta(options.meta) } : {}),
  };

  buffer[writeIndex] = event;
  writeIndex = (writeIndex + 1) % PERF_TRACE_CAPACITY;
  if (eventCount < PERF_TRACE_CAPACITY) {
    eventCount += 1;
  }
  return event;
}

/**
 * Records sampled keystroke handler durations (every 10th keystroke, or any slow >=16ms)
 * so normal typing causes zero allocation storms while still capturing stalls.
 */
export function recordSampledKeystroke(durationMs: number): void {
  keystrokeCounter += 1;
  if (durationMs >= KEYSTROKE_SLOW_MS || keystrokeCounter % KEYSTROKE_SAMPLE_EVERY === 0) {
    recordTrace('editor.keystroke', {
      durationMs,
      meta: { sampleIndex: keystrokeCounter, slow: durationMs >= KEYSTROKE_SLOW_MS },
    });
  }
}

export function markNoteOpenTap(target: 'read' | 'edit' | 'new'): void {
  noteOpenTapPerfMs = nowMs();
  recordTrace('note.open.tap', { meta: { target } });
}

export function getMsSinceNoteOpenTap(): number | undefined {
  if (noteOpenTapPerfMs === null) return undefined;
  return round1(Math.max(0, nowMs() - noteOpenTapPerfMs));
}

export function clearNoteOpenTapMark(): void {
  noteOpenTapPerfMs = null;
}

export function getPerfNow(): number {
  return nowMs();
}

/**
 * Attaches a single PerformanceObserver for 'longtask' entries if supported by the browser.
 * Safe no-op in unsupported environments (e.g. Safari versions without longtask or jsdom).
 */
export function initLongTaskObserver(): void {
  if (longTaskObserverInitialized) return;
  longTaskObserverInitialized = true;
  if (typeof PerformanceObserver === 'undefined') return;
  try {
    const supported =
      typeof PerformanceObserver.supportedEntryTypes !== 'undefined' &&
      Array.isArray(PerformanceObserver.supportedEntryTypes)
        ? PerformanceObserver.supportedEntryTypes.includes('longtask')
        : true;
    if (!supported) return;

    longTaskObserver = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        recordTrace('perf.longtask', {
          durationMs: entry.duration,
          meta: { startTimeMs: entry.startTime },
        });
      }
    });
    longTaskObserver.observe({ entryTypes: ['longtask'] });
  } catch {
    longTaskObserver = null;
  }
}

export function getTraceEvents(): PerfTraceEvent[] {
  const result: PerfTraceEvent[] = [];
  if (eventCount === 0) return result;
  const start = eventCount < PERF_TRACE_CAPACITY ? 0 : writeIndex;
  for (let i = 0; i < eventCount; i++) {
    const item = buffer[(start + i) % PERF_TRACE_CAPACITY];
    if (item) result.push(item);
  }
  return result;
}

export function clearPerfTrace(): void {
  buffer.fill(undefined);
  writeIndex = 0;
  eventCount = 0;
  keystrokeCounter = 0;
  noteOpenTapPerfMs = null;
}

export function resetPerfTraceForTests(): void {
  clearPerfTrace();
  nextSeq = 1;
  originPerfMs = nowMs();
  if (longTaskObserver) {
    try {
      longTaskObserver.disconnect();
    } catch {
      // ignore
    }
    longTaskObserver = null;
  }
  longTaskObserverInitialized = false;
}
