import { getBookMeta } from '../src/lib/bibleBooks.js';
import volume1Plan from '../src/lib/plans/two-year-volume-1.json' with { type: 'json' };
import {
  extractBearerToken,
  getFirebaseProjectId,
  resetFirebaseAuthCache,
  verifyFirebaseIdToken,
} from './_firebaseAuth.js';

export type CanonicalBibleVersion = 'ESV' | 'WEB' | 'ASV' | 'KJV';

export const DEFAULT_VERSION: CanonicalBibleVersion = 'ESV';

export const ESV_COPYRIGHT =
  'Scripture quotations are from the ESV® Bible (The Holy Bible, English Standard Version®), © 2001 by Crossway, a publishing ministry of Good News Publishers. Used by permission. All rights reserved.';
export const ESV_COPYRIGHT_URL = 'https://www.esv.org';

const DEFAULT_COPYRIGHT_BY_VERSION: Record<CanonicalBibleVersion, string> = {
  ESV: ESV_COPYRIGHT,
  WEB: 'World English Bible (WEB) — Public Domain.',
  ASV: 'American Standard Version (ASV) — Public Domain.',
  KJV: 'King James Version (KJV) — Public Domain.',
};

const API_BIBLE_IDS: Record<Exclude<CanonicalBibleVersion, 'ESV'>, string> = {
  WEB: '9879dbb7cfe39e4d-01',
  ASV: '06125adad2d5898a-01',
  KJV: 'de4e12af7f28f599-01',
};

const LEGACY_ID_TO_VERSION: Record<string, CanonicalBibleVersion> = {
  '9879dbb7cfe39e4d-01': 'WEB',
  '06125adad2d5898a-01': 'ASV',
  'de4e12af7f28f599-01': 'KJV',
  esv: 'ESV',
  web: 'WEB',
  asv: 'ASV',
  kjv: 'KJV',
};

export interface ScriptureProxyPayload {
  ref: string;
  version: CanonicalBibleVersion;
  html: string;
  copyright: string;
  copyrightUrl?: string;
  fumsToken?: string;
  fallback?: boolean;
  fallbackFrom?: CanonicalBibleVersion;
  fallbackReason?: string;
}

export interface ValidatedRefSegment {
  book: string;
  osis: string;
  chapterStart: number;
  chapterEnd: number;
  verseStart?: number;
  verseEnd?: number;
  normalized: string;
  osisId: string;
}

export interface ValidatedScriptureRef {
  normalizedRef: string;
  segments: ValidatedRefSegment[];
  totalChapters: number;
}

const MAX_REF_LENGTH = 200;
const MAX_SEGMENTS = 5;
const MAX_CHAPTERS_PER_SEGMENT = 12;
const MAX_TOTAL_CHAPTERS = 12;
const MAX_VERSE_NUMBER = 176; // Psalm 119

export const ESV_CACHE_TTL_MS = 36 * 60 * 60 * 1000; // 36 hours
export const ESV_MAX_STORED_VERSES = 500; // Strict Crossway free non-commercial cap
export const NON_ESV_MAX_AGE_SECS = 14 * 24 * 60 * 60; // 14 days (<=14d)

const RATE_LIMIT_WINDOW_MS = 60_000;
export const PER_IP_MAX_PER_MIN = 40;
export const PER_USER_MAX_PER_MIN = 30;
const GLOBAL_ESV_MAX_PER_MIN = 55; // Crossway hard limit is 60/min

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface EsvCacheEntry {
  payload: ScriptureProxyPayload;
  verseCount: number;
  cachedAt: number;
}

// Server-side in-memory ESV cache restricted strictly to today's reading-plan chapters
const esvPlanCache = new Map<string, EsvCacheEntry>();

// Per-IP, per-user, and global Crossway rate limit windows
const ipRequestTimestamps = new Map<string, number[]>();
const userRequestTimestamps = new Map<string, number[]>();
let globalEsvTimestamps: number[] = [];

export function resetScriptureProxyState(): void {
  esvPlanCache.clear();
  ipRequestTimestamps.clear();
  userRequestTimestamps.clear();
  globalEsvTimestamps = [];
  resetFirebaseAuthCache();
}

export function getEsvCacheStats(now: number = Date.now()): {
  entries: number;
  totalVerses: number;
  keys: string[];
} {
  evictExpiredEsvCache(now);
  let totalVerses = 0;
  for (const entry of esvPlanCache.values()) {
    totalVerses += entry.verseCount;
  }
  return {
    entries: esvPlanCache.size,
    totalVerses,
    keys: Array.from(esvPlanCache.keys()),
  };
}

export function normalizeRequestedVersion(raw?: string | null): CanonicalBibleVersion | null {
  if (!raw || !raw.trim()) return DEFAULT_VERSION;
  const cleaned = raw.trim().toLowerCase();
  return LEGACY_ID_TO_VERSION[cleaned] ?? null;
}

function validateSingleSegment(rawSegment: string): ValidatedRefSegment | null {
  const cleaned = rawSegment.trim().replace(/[–—]/g, '-').replace(/\s+/g, ' ');
  if (!cleaned) return null;

  const match = cleaned.match(/^((?:[1-3]\s+)?[A-Za-z][A-Za-z\s.]*?)(?:\s+(\d.*))?$/);
  if (!match) return null;

  const bookRaw = match[1].trim();
  const rest = match[2]?.trim();
  const meta = getBookMeta(bookRaw);
  if (!meta) return null;

  // Single-chapter book with no chapter number (e.g. "Philemon", "Jude")
  if (!rest) {
    if (meta.chapters !== 1) return null;
    return {
      book: meta.name,
      osis: meta.osis,
      chapterStart: 1,
      chapterEnd: 1,
      normalized: `${meta.name} 1`,
      osisId: `${meta.osis}.1`,
    };
  }

  // Cross-chapter verse range: "11:1-12:20"
  const crossChapter = rest.match(/^(\d+):(\d+)\s*-\s*(\d+):(\d+)$/);
  if (crossChapter) {
    const c1 = Number(crossChapter[1]);
    const v1 = Number(crossChapter[2]);
    const c2 = Number(crossChapter[3]);
    const v2 = Number(crossChapter[4]);
    if (
      c1 < 1 ||
      c2 < c1 ||
      c2 > meta.chapters ||
      c2 - c1 + 1 > MAX_CHAPTERS_PER_SEGMENT ||
      v1 < 1 ||
      v1 > MAX_VERSE_NUMBER ||
      v2 < 1 ||
      v2 > MAX_VERSE_NUMBER ||
      (c1 === c2 && v2 < v1)
    ) {
      return null;
    }
    return {
      book: meta.name,
      osis: meta.osis,
      chapterStart: c1,
      chapterEnd: c2,
      verseStart: v1,
      verseEnd: v2,
      normalized: `${meta.name} ${c1}:${v1}-${c2}:${v2}`,
      osisId: `${meta.osis}.${c1}.${v1}-${meta.osis}.${c2}.${v2}`,
    };
  }

  // Chapter to chapter:verse range: "40-41:20"
  const chapterToChapterVerse = rest.match(/^(\d+)\s*-\s*(\d+):(\d+)$/);
  if (chapterToChapterVerse) {
    const c1 = Number(chapterToChapterVerse[1]);
    const c2 = Number(chapterToChapterVerse[2]);
    const v2 = Number(chapterToChapterVerse[3]);
    if (
      c1 < 1 ||
      c2 < c1 ||
      c2 > meta.chapters ||
      c2 - c1 + 1 > MAX_CHAPTERS_PER_SEGMENT ||
      v2 < 1 ||
      v2 > MAX_VERSE_NUMBER
    ) {
      return null;
    }
    const normalized =
      c1 === c2 ? `${meta.name} ${c1}:1-${v2}` : `${meta.name} ${c1}-${c2}:${v2}`;
    return {
      book: meta.name,
      osis: meta.osis,
      chapterStart: c1,
      chapterEnd: c2,
      verseEnd: v2,
      normalized,
      osisId: `${meta.osis}.${c1}.1-${meta.osis}.${c2}.${v2}`,
    };
  }

  // Single chapter with single verse, verse range, or comma-separated verses: "3:16", "1:1-38", "8:1, 28"
  const singleChapterVerse = rest.match(
    /^(\d+):(\d+(?:\s*-\s*\d+)?(?:\s*,\s*\d+(?:\s*-\s*\d+)?)*)$/,
  );
  if (singleChapterVerse) {
    const ch = Number(singleChapterVerse[1]);
    if (ch < 1 || ch > meta.chapters) return null;
    const verseParts = singleChapterVerse[2].split(',').map((p) => p.trim());
    let firstVerse: number | undefined;
    let lastVerse: number | undefined;
    const normalizedParts: string[] = [];

    for (const part of verseParts) {
      const rangeMatch = part.match(/^(\d+)(?:\s*-\s*(\d+))?$/);
      if (!rangeMatch) return null;
      const v1 = Number(rangeMatch[1]);
      const v2 = rangeMatch[2] ? Number(rangeMatch[2]) : v1;
      if (v1 < 1 || v1 > MAX_VERSE_NUMBER || v2 < v1 || v2 > MAX_VERSE_NUMBER) {
        return null;
      }
      if (firstVerse === undefined) firstVerse = v1;
      lastVerse = v2;
      normalizedParts.push(rangeMatch[2] ? `${v1}-${v2}` : `${v1}`);
    }

    const isSimple = verseParts.length === 1;
    const normalized = `${meta.name} ${ch}:${normalizedParts.join(', ')}`;
    const osisId =
      isSimple && firstVerse !== undefined && lastVerse !== undefined
        ? firstVerse === lastVerse
          ? `${meta.osis}.${ch}.${firstVerse}`
          : `${meta.osis}.${ch}.${firstVerse}-${meta.osis}.${ch}.${lastVerse}`
        : `${meta.osis}.${ch}`;

    return {
      book: meta.name,
      osis: meta.osis,
      chapterStart: ch,
      chapterEnd: ch,
      verseStart: firstVerse,
      verseEnd: lastVerse,
      normalized,
      osisId,
    };
  }

  // Chapter range: "9-10"
  const chapterRange = rest.match(/^(\d+)\s*-\s*(\d+)$/);
  if (chapterRange) {
    const c1 = Number(chapterRange[1]);
    const c2 = Number(chapterRange[2]);
    if (
      c1 < 1 ||
      c2 < c1 ||
      c2 > meta.chapters ||
      c2 - c1 + 1 > MAX_CHAPTERS_PER_SEGMENT
    ) {
      return null;
    }
    return {
      book: meta.name,
      osis: meta.osis,
      chapterStart: c1,
      chapterEnd: c2,
      normalized: c1 === c2 ? `${meta.name} ${c1}` : `${meta.name} ${c1}-${c2}`,
      osisId: c1 === c2 ? `${meta.osis}.${c1}` : `${meta.osis}.${c1}-${meta.osis}.${c2}`,
    };
  }

  // Single chapter: "1"
  const singleChapter = rest.match(/^(\d+)$/);
  if (singleChapter) {
    const ch = Number(singleChapter[1]);
    if (ch < 1 || ch > meta.chapters) return null;
    return {
      book: meta.name,
      osis: meta.osis,
      chapterStart: ch,
      chapterEnd: ch,
      normalized: `${meta.name} ${ch}`,
      osisId: `${meta.osis}.${ch}`,
    };
  }

  return null;
}

/**
 * Splits a multi-chapter segment (e.g. "Isaiah 40-41:20", "Exodus 11:1-12:20")
 * into per-chapter chunks for graceful degradation when an upstream API rejects
 * a cross-chapter range.
 */
export function expandSegmentToChapterChunks(seg: ValidatedRefSegment): ValidatedRefSegment[] {
  if (seg.chapterStart === seg.chapterEnd) return [seg];

  const chunks: ValidatedRefSegment[] = [];
  for (let ch = seg.chapterStart; ch <= seg.chapterEnd; ch++) {
    const isFirst = ch === seg.chapterStart;
    const isLast = ch === seg.chapterEnd;

    if (isFirst && seg.verseStart && seg.verseStart > 1) {
      chunks.push({
        book: seg.book,
        osis: seg.osis,
        chapterStart: ch,
        chapterEnd: ch,
        verseStart: seg.verseStart,
        verseEnd: MAX_VERSE_NUMBER,
        normalized: `${seg.book} ${ch}:${seg.verseStart}-${MAX_VERSE_NUMBER}`,
        osisId: `${seg.osis}.${ch}.${seg.verseStart}-${seg.osis}.${ch}.${MAX_VERSE_NUMBER}`,
      });
    } else if (isLast && seg.verseEnd) {
      chunks.push({
        book: seg.book,
        osis: seg.osis,
        chapterStart: ch,
        chapterEnd: ch,
        verseStart: 1,
        verseEnd: seg.verseEnd,
        normalized: `${seg.book} ${ch}:1-${seg.verseEnd}`,
        osisId: `${seg.osis}.${ch}.1-${seg.osis}.${ch}.${seg.verseEnd}`,
      });
    } else {
      chunks.push({
        book: seg.book,
        osis: seg.osis,
        chapterStart: ch,
        chapterEnd: ch,
        normalized: `${seg.book} ${ch}`,
        osisId: `${seg.osis}.${ch}`,
      });
    }
  }
  return chunks;
}

/**
 * Validates a human scripture reference against bundled 66-book canonical bounds.
 * Supports single refs ("Genesis 1", "Luke 1:1-38", "Isaiah 40-41:20",
 * "Exodus 11:1-12:20", "Philemon") and semicolon-separated multi-refs.
 * Rejects arbitrary text, out-of-range chapters, and oversized ranges.
 */
export function validateScriptureRef(
  rawRef: string | null | undefined,
): ValidatedScriptureRef | null {
  if (!rawRef || typeof rawRef !== 'string') return null;
  const trimmed = rawRef.trim();
  if (!trimmed || trimmed.length > MAX_REF_LENGTH) return null;

  const rawSegments = trimmed
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  if (rawSegments.length === 0 || rawSegments.length > MAX_SEGMENTS) return null;

  const segments: ValidatedRefSegment[] = [];
  let totalChapters = 0;

  for (const seg of rawSegments) {
    const validated = validateSingleSegment(seg);
    if (validated) {
      totalChapters += validated.chapterEnd - validated.chapterStart + 1;
      if (totalChapters > MAX_TOTAL_CHAPTERS) return null;
      segments.push(validated);
      continue;
    }

    // Support legacy comma-separated multi-book strings (e.g. "Genesis 1, Matthew 1")
    if (seg.includes(',')) {
      const subParts = seg
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      if (subParts.length > 1 && segments.length + subParts.length <= MAX_SEGMENTS) {
        let allValid = true;
        for (const sub of subParts) {
          const subValidated = validateSingleSegment(sub);
          if (!subValidated) {
            allValid = false;
            break;
          }
          totalChapters += subValidated.chapterEnd - subValidated.chapterStart + 1;
          if (totalChapters > MAX_TOTAL_CHAPTERS) {
            allValid = false;
            break;
          }
          segments.push(subValidated);
        }
        if (allValid) continue;
      }
    }

    return null;
  }

  return {
    normalizedRef: segments.map((s) => s.normalized).join('; '),
    segments,
    totalChapters,
  };
}

function formatUtcIsoDate(ms: number): string {
  const dt = new Date(ms);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseUtcIsoDateMs(iso: string): number | null {
  if (!ISO_DATE_RE.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d);
  const dt = new Date(ms);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return ms;
}

function diffUtcDays(startIso: string, targetIso: string): number {
  const s = parseUtcIsoDateMs(startIso);
  const t = parseUtcIsoDateMs(targetIso);
  if (s === null || t === null) return 0;
  return Math.round((t - s) / 86_400_000);
}

interface RawPlanDay {
  day: number;
  readings: Array<{ label: string }>;
}

const PLAN_START_DATE: string = volume1Plan.startDate;
const PLAN_DAYS: RawPlanDay[] = volume1Plan.days as RawPlanDay[];

function getNormalizedReadingsForIsoDate(dateIso: string): string[] {
  const rawDay = diffUtcDays(PLAN_START_DATE, dateIso) + 1;
  // Before start date, Today displays Day 1 preview (Genesis 1 & Matthew 1)
  const dayNum = rawDay < 1 ? 1 : Math.min(PLAN_DAYS.length, rawDay);
  const entry = PLAN_DAYS[dayNum - 1];
  if (!entry?.readings?.length) return [];
  const out: string[] = [];
  for (const r of entry.readings) {
    const validated = validateScriptureRef(r.label);
    if (validated) out.push(validated.normalizedRef);
  }
  return out;
}

/**
 * Returns a cache key (`YYYY-MM-DD::NormalizedRef`) ONLY if `normalizedRef` is one of
 * today's scheduled reading-plan chapters (accepting an optional client `planDate` within
 * ±1 calendar day of server UTC date to cover all user timezones cleanly).
 */
export function resolveTodaysPlanCacheKey(
  normalizedRef: string,
  requestedPlanDate?: string | null,
  now: number = Date.now(),
): string | null {
  const todayUtc = formatUtcIsoDate(now);
  let dateKey = todayUtc;

  if (requestedPlanDate && ISO_DATE_RE.test(requestedPlanDate)) {
    const delta = Math.abs(diffUtcDays(todayUtc, requestedPlanDate));
    if (delta <= 1) {
      dateKey = requestedPlanDate;
    }
  }

  const readings = getNormalizedReadingsForIsoDate(dateKey);
  if (readings.includes(normalizedRef)) {
    return `${dateKey}::${normalizedRef}`;
  }

  if (!requestedPlanDate) {
    for (const offset of [-1, 1]) {
      const altDate = formatUtcIsoDate(now + offset * 86_400_000);
      if (getNormalizedReadingsForIsoDate(altDate).includes(normalizedRef)) {
        return `${altDate}::${normalizedRef}`;
      }
    }
  }

  return null;
}

export function estimateVerseCount(html: string, totalChapters: number): number {
  const markers = html.match(/class=["'][^"']*(?:verse-num|chapter-num)[^"']*["']/gi);
  if (markers && markers.length > 0) return markers.length;
  return Math.max(1, totalChapters * 40);
}

function evictExpiredEsvCache(now: number): void {
  for (const [key, entry] of esvPlanCache.entries()) {
    if (now - entry.cachedAt >= ESV_CACHE_TTL_MS) {
      esvPlanCache.delete(key);
    }
  }
}

function getTotalCachedEsvVerses(): number {
  let sum = 0;
  for (const entry of esvPlanCache.values()) {
    sum += entry.verseCount;
  }
  return sum;
}

function getCachedEsvPlanChapter(cacheKey: string, now: number): ScriptureProxyPayload | null {
  evictExpiredEsvCache(now);
  const hit = esvPlanCache.get(cacheKey);
  if (!hit) return null;
  return hit.payload;
}

function setCachedEsvPlanChapter(
  cacheKey: string,
  payload: ScriptureProxyPayload,
  verseCount: number,
  now: number,
): boolean {
  evictExpiredEsvCache(now);
  if (verseCount > ESV_MAX_STORED_VERSES) return false;

  esvPlanCache.delete(cacheKey);

  while (getTotalCachedEsvVerses() + verseCount > ESV_MAX_STORED_VERSES && esvPlanCache.size > 0) {
    const oldestKey = esvPlanCache.keys().next().value;
    if (!oldestKey) break;
    esvPlanCache.delete(oldestKey);
  }

  if (getTotalCachedEsvVerses() + verseCount > ESV_MAX_STORED_VERSES) {
    return false;
  }

  esvPlanCache.set(cacheKey, {
    payload,
    verseCount,
    cachedAt: now,
  });
  return true;
}

export function getClientIp(request: Request): string {
  const xff = request.headers.get('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp;
  return 'unknown';
}

function checkSlidingWindowLimit(
  store: Map<string, number[]>,
  key: string,
  maxPerMin: number,
  now: number,
): { allowed: boolean; retryAfterSecs: number } {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  const recent = (store.get(key) || []).filter((ts) => ts > cutoff);
  if (recent.length >= maxPerMin) {
    store.set(key, recent);
    const oldest = recent[0] ?? now;
    const retryAfterSecs = Math.max(1, Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfterSecs };
  }
  recent.push(now);
  store.set(key, recent);
  if (store.size > 2000) {
    for (const [k, list] of store.entries()) {
      const pruned = list.filter((ts) => ts > cutoff);
      if (pruned.length === 0) store.delete(k);
    }
  }
  return { allowed: true, retryAfterSecs: 0 };
}

function tryConsumeGlobalEsvQuota(now: number): boolean {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  globalEsvTimestamps = globalEsvTimestamps.filter((ts) => ts > cutoff);
  if (globalEsvTimestamps.length >= GLOBAL_ESV_MAX_PER_MIN) {
    return false;
  }
  globalEsvTimestamps.push(now);
  return true;
}

function stripEmbeddedEsvCopyright(html: string): string {
  return html
    .replace(/<p[^>]*class=["'][^"']*copyright[^"']*["'][^>]*>[\s\S]*?<\/p>/gi, '')
    .replace(/\s*\(<a[^>]*class=["'][^"']*copyright[^"']*["'][^>]*>[\s\S]*?<\/a>\)\s*/gi, '')
    .trim();
}

async function fetchSingleEsvQuery(
  query: string,
  esvApiKey: string,
): Promise<{ canonical?: string; html: string }> {
  const url = new URL('https://api.esv.org/v3/passage/html/');
  url.searchParams.set('q', query);
  url.searchParams.set('include-passage-references', 'false');
  url.searchParams.set('include-verse-numbers', 'true');
  url.searchParams.set('include-first-verse-numbers', 'true');
  url.searchParams.set('include-footnotes', 'false');
  url.searchParams.set('include-footnote-body', 'false');
  url.searchParams.set('include-headings', 'false');
  url.searchParams.set('include-short-copyright', 'true');
  url.searchParams.set('include-copyright', 'false');
  url.searchParams.set('include-audio-link', 'false');

  const response = await fetch(url.toString(), {
    headers: {
      Authorization: `Token ${esvApiKey}`,
    },
  });

  if (!response.ok) {
    throw new Error(`ESV upstream error (${response.status})`);
  }

  const data = (await response.json()) as {
    canonical?: string;
    passages?: string[];
  };

  const rawHtml = Array.isArray(data.passages) ? data.passages.join('\n').trim() : '';
  const cleanedHtml = stripEmbeddedEsvCopyright(rawHtml);
  if (!cleanedHtml) {
    throw new Error('ESV upstream returned empty passage');
  }

  return {
    canonical: data.canonical?.trim(),
    html: cleanedHtml,
  };
}

async function fetchFromEsvApi(
  validated: ValidatedScriptureRef,
  esvApiKey: string,
): Promise<ScriptureProxyPayload> {
  try {
    const single = await fetchSingleEsvQuery(validated.normalizedRef, esvApiKey);
    return {
      ref: single.canonical || validated.normalizedRef,
      version: 'ESV',
      html: single.html,
      copyright: ESV_COPYRIGHT,
      copyrightUrl: ESV_COPYRIGHT_URL,
    };
  } catch (err) {
    // Graceful per-chapter degradation for multi-chapter or multi-segment refs
    const chunks = validated.segments.flatMap(expandSegmentToChapterChunks);
    if (chunks.length <= 1) {
      throw err;
    }

    const htmlParts: string[] = [];
    for (const chunk of chunks) {
      try {
        const res = await fetchSingleEsvQuery(chunk.normalized, esvApiKey);
        htmlParts.push(`<h4>${chunk.normalized}</h4>\n${res.html}`);
      } catch {
        // Continue trying remaining chapters so partial ranges still render cleanly
      }
    }

    if (htmlParts.length === 0) {
      throw err;
    }

    return {
      ref: validated.normalizedRef,
      version: 'ESV',
      html: htmlParts.join('\n'),
      copyright: ESV_COPYRIGHT,
      copyrightUrl: ESV_COPYRIGHT_URL,
    };
  }
}

function extractFumsToken(meta: Record<string, unknown> | undefined): string | undefined {
  if (!meta) return undefined;
  if (typeof meta.fumsToken === 'string' && meta.fumsToken.trim()) return meta.fumsToken.trim();
  if (typeof meta.fumsId === 'string' && meta.fumsId.trim()) return meta.fumsId.trim();
  return undefined;
}

async function fetchApiBiblePassageByOsis(
  bibleId: string,
  osisId: string,
  bibleApiKey: string,
): Promise<{ html: string; reference?: string; copyright?: string; fumsToken?: string } | null> {
  const passageUrl = `https://rest.api.bible/v1/bibles/${bibleId}/passages/${encodeURIComponent(osisId)}?content-type=html&include-notes=false&include-titles=false&include-chapter-numbers=false&include-verse-numbers=true&include-verse-spans=false`;
  const res = await fetch(passageUrl, {
    headers: { 'api-key': bibleApiKey },
  });
  if (!res.ok) return null;

  const json = (await res.json()) as {
    data?: { content?: string; reference?: string; copyright?: string };
    meta?: Record<string, unknown>;
  };
  const html = json.data?.content?.trim();
  if (!html) return null;

  return {
    html,
    reference: json.data?.reference?.trim(),
    copyright: json.data?.copyright?.trim(),
    fumsToken: extractFumsToken(json.meta),
  };
}

async function fetchApiBibleSearch(
  bibleId: string,
  query: string,
  bibleApiKey: string,
): Promise<{ html: string; copyright?: string; fumsToken?: string } | null> {
  const searchUrl = `https://rest.api.bible/v1/bibles/${bibleId}/search?query=${encodeURIComponent(query)}`;
  const searchRes = await fetch(searchUrl, {
    headers: { 'api-key': bibleApiKey },
  });
  if (!searchRes.ok) return null;

  const json = (await searchRes.json()) as {
    data?: {
      passages?: Array<{ content?: string; copyright?: string }>;
      verses?: Array<{ text?: string }>;
      copyright?: string;
    };
    meta?: Record<string, unknown>;
  };

  let html = '';
  let copyright = json.data?.copyright?.trim() || '';

  if (json.data?.passages && json.data.passages.length > 0) {
    html = json.data.passages
      .map((p) => p.content?.trim())
      .filter(Boolean)
      .join('\n');
    if (!copyright) {
      copyright = json.data.passages.find((p) => p.copyright)?.copyright?.trim() || '';
    }
  } else if (json.data?.verses && json.data.verses.length > 0) {
    const joined = json.data.verses
      .map((v) => v.text?.trim())
      .filter(Boolean)
      .join(' ');
    if (joined) html = `<p>${joined}</p>`;
  }

  if (!html) return null;
  return {
    html,
    copyright: copyright || undefined,
    fumsToken: extractFumsToken(json.meta),
  };
}

async function fetchSingleSegmentApiBible(
  bibleId: string,
  seg: ValidatedRefSegment,
  bibleApiKey: string,
): Promise<{ html: string; reference?: string; copyright?: string; fumsToken?: string } | null> {
  // 1. Try direct OSIS passage lookup
  const direct = await fetchApiBiblePassageByOsis(bibleId, seg.osisId, bibleApiKey);
  if (direct) return direct;

  // 2. For multi-chapter ranges (e.g. Isaiah 40-41:20), degrade gracefully per chapter
  if (seg.chapterEnd > seg.chapterStart) {
    const chunks = expandSegmentToChapterChunks(seg);
    const htmlParts: string[] = [];
    let copyright: string | undefined;
    let fumsToken: string | undefined;

    for (const chunk of chunks) {
      let chunkResult = await fetchApiBiblePassageByOsis(bibleId, chunk.osisId, bibleApiKey);
      // If a tail-verse clamped chunk (e.g. ISA.40.12-ISA.40.176) failed, retry whole chapter
      if (!chunkResult && chunk.verseEnd === MAX_VERSE_NUMBER) {
        chunkResult = await fetchApiBiblePassageByOsis(
          bibleId,
          `${chunk.osis}.${chunk.chapterStart}`,
          bibleApiKey,
        );
      }
      if (!chunkResult) {
        chunkResult = await fetchApiBibleSearch(bibleId, chunk.normalized, bibleApiKey);
      }
      if (chunkResult) {
        htmlParts.push(`<h4>${chunk.normalized}</h4>\n${chunkResult.html}`);
        if (!copyright && chunkResult.copyright) copyright = chunkResult.copyright;
        if (!fumsToken && chunkResult.fumsToken) fumsToken = chunkResult.fumsToken;
      }
    }

    if (htmlParts.length > 0) {
      return {
        html: htmlParts.join('\n'),
        reference: seg.normalized,
        copyright,
        fumsToken,
      };
    }
  }

  // 3. Fallback to /search for single-chapter or edge cases
  const searched = await fetchApiBibleSearch(bibleId, seg.normalized, bibleApiKey);
  if (searched) {
    return {
      ...searched,
      reference: seg.normalized,
    };
  }
  return null;
}

async function fetchFromApiBible(
  validated: ValidatedScriptureRef,
  version: Exclude<CanonicalBibleVersion, 'ESV'>,
  bibleApiKey: string,
): Promise<ScriptureProxyPayload> {
  const bibleId = API_BIBLE_IDS[version];

  if (validated.segments.length === 1) {
    const single = await fetchSingleSegmentApiBible(bibleId, validated.segments[0], bibleApiKey);
    if (!single) {
      throw new Error('API.Bible returned no matching passage');
    }
    return {
      ref: single.reference || validated.normalizedRef,
      version,
      html: single.html,
      copyright: single.copyright || DEFAULT_COPYRIGHT_BY_VERSION[version],
      ...(single.fumsToken ? { fumsToken: single.fumsToken } : {}),
    };
  }

  // Multi-segment ref (e.g. "John 3:16; Romans 8:28"): fetch each segment cleanly & stitch
  const htmlParts: string[] = [];
  let copyright = '';
  let fumsToken: string | undefined;

  for (const seg of validated.segments) {
    const segResult = await fetchSingleSegmentApiBible(bibleId, seg, bibleApiKey);
    if (segResult) {
      htmlParts.push(`<h4>${seg.normalized}</h4>\n${segResult.html}`);
      if (!copyright && segResult.copyright) copyright = segResult.copyright;
      if (!fumsToken && segResult.fumsToken) fumsToken = segResult.fumsToken;
    }
  }

  if (htmlParts.length === 0) {
    throw new Error('API.Bible returned no matching passage');
  }

  return {
    ref: validated.normalizedRef,
    version,
    html: htmlParts.join('\n'),
    copyright: copyright || DEFAULT_COPYRIGHT_BY_VERSION[version],
    ...(fumsToken ? { fumsToken } : {}),
  };
}

function jsonResponse(
  body: unknown,
  status: number,
  cacheControl: string,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
      Vary: 'Authorization',
      ...extraHeaders,
    },
  });
}

export async function handleScriptureRequest(
  request: Request,
  options?: { now?: number; firebaseProjectId?: string },
): Promise<Response> {
  const now = options?.now ?? Date.now();

  // 1. Require Firebase Auth Bearer token (no anonymous access)
  const bearerToken = extractBearerToken(request);
  if (!bearerToken) {
    return jsonResponse({ error: 'Authentication required' }, 401, 'no-store');
  }

  // 2. Per-IP rate limit (protects token verification & upstream quotas)
  const ip = getClientIp(request);
  const ipRate = checkSlidingWindowLimit(ipRequestTimestamps, ip, PER_IP_MAX_PER_MIN, now);
  if (!ipRate.allowed) {
    return jsonResponse(
      { error: 'Too many scripture requests. Please wait a moment and try again.' },
      429,
      'no-store',
      { 'Retry-After': String(ipRate.retryAfterSecs) },
    );
  }

  // 3. Verify Firebase ID token server-side
  const projectId = options?.firebaseProjectId ?? getFirebaseProjectId();
  if (!projectId) {
    return jsonResponse({ error: 'Authentication verification not configured' }, 503, 'no-store');
  }

  let verifiedUser;
  try {
    verifiedUser = await verifyFirebaseIdToken(bearerToken, { projectId, now });
  } catch (err) {
    console.error('Firebase token verification error:', err);
    return jsonResponse({ error: 'Authentication verification failed' }, 401, 'no-store');
  }
  if (!verifiedUser) {
    return jsonResponse({ error: 'Invalid or expired authentication token' }, 401, 'no-store');
  }

  // 4. Per-user rate limit
  const userRate = checkSlidingWindowLimit(
    userRequestTimestamps,
    verifiedUser.uid,
    PER_USER_MAX_PER_MIN,
    now,
  );
  if (!userRate.allowed) {
    return jsonResponse(
      { error: 'Too many scripture requests. Please wait a moment and try again.' },
      429,
      'no-store',
      { 'Retry-After': String(userRate.retryAfterSecs) },
    );
  }

  // 5. Validate query params (version & ref)
  const url = new URL(request.url);
  const rawRef = url.searchParams.get('ref');
  const rawVersion = url.searchParams.get('version');
  const requestedPlanDate = url.searchParams.get('planDate');

  const version = normalizeRequestedVersion(rawVersion);
  if (!version) {
    return jsonResponse({ error: 'Unsupported Bible version' }, 400, 'no-store');
  }

  const validated = validateScriptureRef(rawRef);
  if (!validated) {
    return jsonResponse({ error: 'Invalid scripture reference' }, 400, 'no-store');
  }

  const esvApiKey = process.env.ESV_API_KEY?.trim();
  const bibleApiKey = process.env.BIBLE_API_KEY?.trim();

  if (version === 'ESV') {
    const planCacheKey = resolveTodaysPlanCacheKey(
      validated.normalizedRef,
      requestedPlanDate,
      now,
    );

    if (planCacheKey) {
      const cached = getCachedEsvPlanChapter(planCacheKey, now);
      if (cached) {
        return jsonResponse(cached, 200, 'private, max-age=300', {
          'X-Scripture-Cache': 'HIT',
        });
      }
    }

    let esvError: unknown = null;
    if (!esvApiKey) {
      esvError = new Error('ESV_API_KEY not configured');
    } else if (!tryConsumeGlobalEsvQuota(now)) {
      esvError = new Error('ESV per-minute quota guard triggered');
    } else {
      try {
        const esvPayload = await fetchFromEsvApi(validated, esvApiKey);
        if (planCacheKey) {
          const verseCount = estimateVerseCount(esvPayload.html, validated.totalChapters);
          setCachedEsvPlanChapter(planCacheKey, esvPayload, verseCount, now);
          return jsonResponse(esvPayload, 200, 'private, max-age=300', {
            'X-Scripture-Cache': 'MISS',
          });
        }
        // Arbitrary passage searches / note lookups: strict no-store passthrough
        return jsonResponse(esvPayload, 200, 'no-store', {
          'X-Scripture-Cache': 'BYPASS',
        });
      } catch (err) {
        esvError = err;
      }
    }

    // ESV failed or rate-limited -> fall back to WEB so passages are never blank
    if (esvError) {
      if (bibleApiKey) {
        try {
          const webPayload = await fetchFromApiBible(validated, 'WEB', bibleApiKey);
          return jsonResponse(
            {
              ...webPayload,
              fallback: true,
              fallbackFrom: 'ESV' as const,
              fallbackReason: 'ESV unavailable, showing WEB',
            },
            200,
            'no-store',
            { 'X-Scripture-Cache': 'FALLBACK' },
          );
        } catch (webErr) {
          console.error('ESV and WEB fallback both failed:', esvError, webErr);
        }
      } else {
        console.error('ESV failed and BIBLE_API_KEY not configured:', esvError);
      }
      return jsonResponse({ error: 'Scripture temporarily unavailable' }, 502, 'no-store');
    }
  }

  // Non-ESV (WEB, ASV, KJV) via API.Bible — private browser cache <= 14d (never shared CDN without auth)
  if (!bibleApiKey) {
    return jsonResponse({ error: 'Scripture service not configured' }, 503, 'no-store');
  }

  try {
    const payload = await fetchFromApiBible(
      validated,
      version as Exclude<CanonicalBibleVersion, 'ESV'>,
      bibleApiKey,
    );
    return jsonResponse(payload, 200, `private, max-age=${NON_ESV_MAX_AGE_SECS}`, {
      'X-Scripture-Cache': 'PRIVATE',
    });
  } catch (err) {
    console.error(`Failed to fetch ${version} passage:`, err);
    return jsonResponse({ error: 'Failed to load scripture passage' }, 502, 'no-store');
  }
}
