/**
 * bibleApi.ts
 * Helper functions to fetch passages and verses from api.bible.
 * The API key is sourced from VITE_BIBLE_API_KEY environment variable.
 */

import { toApiBiblePassageId, type PlanReading } from './readingPlan';

const DEFAULT_BIBLE_ID = '9879dbb7cfe39e4d-01'; // WEB
const passageCache = new Map<string, string>();

export function clearBiblePassageCache() {
  passageCache.clear();
}

export function getPreferredBibleId(): string {
  return localStorage.getItem('preferredBibleId') || DEFAULT_BIBLE_ID;
}

/**
 * Fetches full chapters, chapter ranges, or verse ranges via api.bible's
 * `/passages/{passageId}` endpoint (avoids `/search` pagination/truncation on
 * long chapters like Psalm 119 or multi-chapter ranges). Falls back to
 * `fetchBibleText(label)` if `/passages` fails.
 */
export async function fetchBiblePassage(
  reading: PlanReading | { osisPassageId: string; fallbackQuery?: string },
  bibleIdOverride?: string,
): Promise<string | null> {
  const apiKey = import.meta.env.VITE_BIBLE_API_KEY;
  if (!apiKey) {
    console.warn('VITE_BIBLE_API_KEY not found. Please add it to .env.local');
    return null;
  }

  const bibleId = bibleIdOverride || getPreferredBibleId();
  const passageId = 'osisPassageId' in reading ? reading.osisPassageId : toApiBiblePassageId(reading);
  const fallbackQuery = 'osisPassageId' in reading ? reading.fallbackQuery : reading.label;
  const cacheKey = `${bibleId}:${passageId}`;

  if (passageCache.has(cacheKey)) {
    return passageCache.get(cacheKey)!;
  }

  try {
    const params = new URLSearchParams({
      'content-type': 'html',
      'include-notes': 'false',
      'include-titles': 'true',
      'include-chapter-numbers': 'true',
      'include-verse-numbers': 'true',
    });
    const url = `https://rest.api.bible/v1/bibles/${bibleId}/passages/${encodeURIComponent(passageId)}?${params.toString()}`;
    const res = await fetch(url, {
      headers: {
        'api-key': apiKey,
      },
    });

    if (res.ok) {
      const data = await res.json();
      const html: string | undefined = data?.data?.content;
      if (html) {
        passageCache.set(cacheKey, html);
        return html;
      }
    } else {
      console.warn('api.bible passage error', res.statusText);
    }
  } catch (err) {
    console.error('Failed to fetch bible passage:', err);
  }

  if (fallbackQuery) {
    const fallback = await fetchBibleText(fallbackQuery);
    if (fallback) {
      passageCache.set(cacheKey, fallback);
    }
    return fallback;
  }

  return null;
}

export async function fetchBibleText(query: string): Promise<string | null> {
  const apiKey = import.meta.env.VITE_BIBLE_API_KEY;
  if (!apiKey) {
    console.warn('VITE_BIBLE_API_KEY not found. Please add it to .env.local');
    return null;
  }

  try {
    const bibleId = getPreferredBibleId();

    const url = `https://rest.api.bible/v1/bibles/${bibleId}/search?query=${encodeURIComponent(query)}`;
    const res = await fetch(url, {
      headers: {
        'api-key': apiKey,
      },
    });

    if (!res.ok) {
      console.warn('api.bible error', res.statusText);
      return null;
    }

    const data = await res.json();
    if (data.data?.passages?.length > 0) {
      return data.data.passages[0].content; // The content is typically HTML
    } else if (data.data?.verses?.length > 0) {
      return `<p>${data.data.verses.map((v: { text: string }) => v.text).join(' ')}</p>`;
    }
    return null;
  } catch (err) {
    console.error('Failed to fetch bible verse:', err);
    return null;
  }
}
