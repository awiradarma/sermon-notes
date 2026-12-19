import type { PlanReading } from './readingPlan';

/**
 * Client-side scripture loader routed strictly through the server-side
 * `/api/scripture` proxy so no Bible API keys exist in client assets.
 */

export type BibleVersionCode = 'ESV' | 'WEB' | 'ASV' | 'KJV';

export const DEFAULT_BIBLE_VERSION: BibleVersionCode = 'ESV';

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
}

export function normalizeBibleVersion(raw?: string | null): BibleVersionCode {
  if (!raw || !raw.trim()) return DEFAULT_BIBLE_VERSION;
  return LEGACY_BIBLE_ID_MAP[raw.trim().toLowerCase()] ?? DEFAULT_BIBLE_VERSION;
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

// In-memory cache ONLY for non-ESV translations (ESV caching is strictly bounded server-side)
const nonEsvPassageCache = new Map<string, ScriptureResult>();

export function clearBiblePassageCache(): void {
  nonEsvPassageCache.clear();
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
 * Fetches a normalized scripture passage via `/api/scripture`.
 */
export async function fetchScripture(
  ref: string,
  options?: FetchScriptureOptions,
): Promise<ScriptureResult | null> {
  const trimmedRef = ref?.trim();
  if (!trimmedRef) return null;

  const version = options?.version
    ? normalizeBibleVersion(options.version)
    : getPreferredBibleVersion();

  const cacheKey = `${version}:${trimmedRef.toLowerCase()}`;
  if (version !== 'ESV' && nonEsvPassageCache.has(cacheKey)) {
    const cached = nonEsvPassageCache.get(cacheKey)!;
    reportFums(cached.fumsToken);
    return cached;
  }

  try {
    const params = new URLSearchParams({
      ref: trimmedRef,
      version,
    });
    if (options?.planDate) {
      params.set('planDate', options.planDate);
    }

    const response = await fetch(`/api/scripture?${params.toString()}`);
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

    // Never store ESV or fallback responses in client cache
    if (version !== 'ESV' && !result.fallback) {
      nonEsvPassageCache.set(cacheKey, result);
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
