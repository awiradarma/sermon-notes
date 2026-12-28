import { auth } from './firebase';
import type { PlanReading } from './readingPlan';

/**
 * Client-side scripture loader routed strictly through the authenticated
 * server-side `/api/scripture` proxy so no Bible API keys exist in client
 * assets and no anonymous proxy access is permitted.
 */

export type BibleVersionCode = 'ESV' | 'WEB' | 'ASV' | 'KJV';

export const DEFAULT_BIBLE_VERSION: BibleVersionCode = 'ESV';
export const SCRIPTURE_TIMEOUT_MS = 10_000;

export const BIBLE_VERSIONS: ReadonlyArray<{
  code: BibleVersionCode;
  label: string;
  shortLabel: string;
}> = [
  { code: 'ESV', label: 'ESV (English Standard Version)', shortLabel: 'ESV' },
  { code: 'WEB', label: 'WEB (World English Bible)', shortLabel: 'WEB' },
  { code: 'ASV', label: 'ASV (American Standard Version)', shortLabel: 'ASV' },
  { code: 'KJV', label: 'KJV (King James Version)', shortLabel: 'KJV' },
];

const LEGACY_BIBLE_ID_MAP: Record<string, BibleVersionCode> = {
  '9879dbb7cfe39e4d-01': 'WEB',
  '06125adad2d5898a-01': 'ASV',
  'de4e12af7f28f599-01': 'KJV',
  esv: 'ESV',
  web: 'WEB',
  asv: 'ASV',
  kjv: 'KJV',
};

export interface ScriptureResult {
  ref: string;
  version: BibleVersionCode;
  html: string;
  copyright: string;
  copyrightUrl?: string;
  fumsToken?: string;
  fallback?: boolean;
  fallbackFrom?: BibleVersionCode;
  fallbackReason?: string;
}

export interface FetchScriptureOptions {
  version?: string | null;
  planDate?: string;
  timeoutMs?: number;
}

export function normalizeBibleVersion(raw?: string | null): BibleVersionCode {
  if (!raw || !raw.trim()) return DEFAULT_BIBLE_VERSION;
  return LEGACY_BIBLE_ID_MAP[raw.trim().toLowerCase()] ?? DEFAULT_BIBLE_VERSION;
}

/**
 * Normalizes a legacy note's stored `bibleVersion` field.
 * Pre-v1.8 notes stored passages in WEB when `bibleVersion` was unset.
 */
export function normalizeStoredBibleVersion(raw?: string | null): BibleVersionCode {
  if (!raw || !raw.trim()) return 'WEB';
  return LEGACY_BIBLE_ID_MAP[raw.trim().toLowerCase()] ?? 'WEB';
}

export function getPreferredBibleVersion(): BibleVersionCode {
  if (typeof window === 'undefined') return DEFAULT_BIBLE_VERSION;
  try {
    return normalizeBibleVersion(window.localStorage.getItem('preferredBibleId'));
  } catch {
    return DEFAULT_BIBLE_VERSION;
  }
}

export function getBibleVersionShortLabel(version?: string | null): BibleVersionCode {
  return normalizeBibleVersion(version);
}

export function isScriptureAuthAvailable(): boolean {
  return Boolean(auth?.currentUser);
}

async function getFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  const currentUser = auth?.currentUser;
  if (!currentUser || typeof currentUser.getIdToken !== 'function') {
    return null;
  }
  try {
    const token = await currentUser.getIdToken(forceRefresh);
    return token?.trim() || null;
  } catch (err) {
    console.warn('Failed to get Firebase ID token for scripture request:', err);
    return null;
  }
}

// Bounded session-only in-memory caches (NEVER persisted to localStorage, IndexedDB, Firestore, or SW cache).
export const ESV_SESSION_CACHE_MAX = 5;
const esvSessionCache = new Map<string, ScriptureResult>();
const nonEsvPassageCache = new Map<string, ScriptureResult>();
let cachedSessionUid: string | null = null;

export const normalizeScriptureRef = (ref: string): string =>
  ref.trim().replace(/\s*;\s*/g, '; ').replace(/\s+/g, ' ').toLowerCase();

function getEsvCached(key: string): ScriptureResult | null {
  const hit = esvSessionCache.get(key);
  if (!hit) return null;
  esvSessionCache.delete(key);
  esvSessionCache.set(key, hit);
  return hit;
}

function setEsvCached(key: string, value: ScriptureResult): void {
  if (esvSessionCache.has(key)) esvSessionCache.delete(key);
  esvSessionCache.set(key, value);
  while (esvSessionCache.size > ESV_SESSION_CACHE_MAX) {
    const oldest = esvSessionCache.keys().next().value;
    if (oldest === undefined) break;
    esvSessionCache.delete(oldest);
  }
}

export function clearBiblePassageCache(): void {
  esvSessionCache.clear();
  nonEsvPassageCache.clear();
  cachedSessionUid = null;
}

/**
 * Reports an API.Bible FUMS token whenever a non-ESV passage is displayed
 * (including cache hits). ESV carries no FUMS token.
 */
export function reportFums(fumsToken?: string | null): void {
  if (!fumsToken || typeof window === 'undefined') return;
  try {
    const win = window as Window & {
      fums?: (action: string, token: string) => void;
    };
    if (typeof win.fums === 'function') {
      win.fums('trackView', fumsToken);
      return;
    }

    const endpoint = `https://fums.api.bible/f3?t=${encodeURIComponent(fumsToken)}`;
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon(endpoint);
      return;
    }

    if (typeof fetch === 'function') {
      fetch(endpoint, { mode: 'no-cors', keepalive: true }).catch(() => {});
    }
  } catch {
    // Telemetry must never interrupt scripture reading
  }
}

/**
 * Fetches a normalized scripture passage via `/api/scripture` with a verified
 * Firebase Auth ID token (no anonymous access).
 */
export async function fetchScripture(
  ref: string,
  options?: FetchScriptureOptions,
): Promise<ScriptureResult | null> {
  const trimmedRef = ref?.trim();
  if (!trimmedRef) return null;

  const currentUid = auth?.currentUser?.uid ?? null;
  if (!currentUid) {
    clearBiblePassageCache();
    return null;
  }
  if (cachedSessionUid && cachedSessionUid !== currentUid) {
    clearBiblePassageCache();
  }
  cachedSessionUid = currentUid;

  const version = options?.version
    ? normalizeBibleVersion(options.version)
    : getPreferredBibleVersion();

  const cacheKey = `${version}:${normalizeScriptureRef(trimmedRef)}`;
  if (version === 'ESV') {
    const cachedEsv = getEsvCached(cacheKey);
    if (cachedEsv) return cachedEsv;
  } else if (nonEsvPassageCache.has(cacheKey)) {
    const cached = nonEsvPassageCache.get(cacheKey)!;
    reportFums(cached.fumsToken);
    return cached;
  }

  // Offline cache miss: return null cleanly with zero network attempt and no error storm
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return null;
  }

  const token = await getFirebaseIdToken(false);
  if (!token) {
    return null;
  }

  const timeoutMs = options?.timeoutMs ?? SCRIPTURE_TIMEOUT_MS;

  const fetchWithTimeout = async (url: string, bearerToken: string): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, {
        headers: {
          Authorization: `Bearer ${bearerToken}`,
        },
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    const params = new URLSearchParams({
      ref: trimmedRef,
      version,
    });
    if (options?.planDate) {
      params.set('planDate', options.planDate);
    }

    const endpoint = `/api/scripture?${params.toString()}`;
    let response = await fetchWithTimeout(endpoint, token);

    // Retry once with a force-refreshed Firebase ID token if token just expired
    if (response.status === 401) {
      const refreshed = await getFirebaseIdToken(true);
      if (refreshed && refreshed !== token) {
        response = await fetchWithTimeout(endpoint, refreshed);
      }
    }

    if (!response.ok) {
      console.warn('Scripture proxy error', response.status, response.statusText);
      return null;
    }

    const data = (await response.json()) as Partial<ScriptureResult>;
    if (!data || typeof data.html !== 'string' || !data.html.trim()) {
      return null;
    }

    const result: ScriptureResult = {
      ref: typeof data.ref === 'string' && data.ref.trim() ? data.ref : trimmedRef,
      version: normalizeBibleVersion(data.version || version),
      html: data.html,
      copyright: typeof data.copyright === 'string' ? data.copyright : '',
      ...(typeof data.copyrightUrl === 'string' && data.copyrightUrl
        ? { copyrightUrl: data.copyrightUrl }
        : {}),
      ...(typeof data.fumsToken === 'string' && data.fumsToken
        ? { fumsToken: data.fumsToken }
        : {}),
      ...(data.fallback
        ? {
            fallback: true,
            fallbackFrom: normalizeBibleVersion(data.fallbackFrom || 'ESV'),
            fallbackReason:
              typeof data.fallbackReason === 'string' && data.fallbackReason
                ? data.fallbackReason
                : 'ESV unavailable, showing WEB',
          }
        : {}),
    };

    if (result.fumsToken) {
      reportFums(result.fumsToken);
    }

    // Store non-fallback results in memory only (ESV bounded to 5 LRU passages; never persisted)
    if (!result.fallback) {
      if (version === 'ESV') {
        setEsvCached(cacheKey, result);
      } else {
        nonEsvPassageCache.set(cacheKey, result);
      }
    }

    return result;
  } catch (err) {
    console.error('Failed to fetch scripture passage:', err);
    return null;
  }
}

/**
 * Fetches a reading-plan chapter or verse range via `/api/scripture`.
 */
export async function fetchBiblePassage(
  reading: PlanReading,
  options?: FetchScriptureOptions,
): Promise<ScriptureResult | null> {
  return fetchScripture(reading.label, options);
}

/**
 * Fetches arbitrary scripture references (single or semicolon-separated) via `/api/scripture`.
 */
export async function fetchBibleText(
  query: string,
  options?: FetchScriptureOptions,
): Promise<ScriptureResult | null> {
  return fetchScripture(query, options);
}
