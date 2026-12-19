import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET } from '../api/scripture.js';
import {
  ESV_CACHE_TTL_MS,
  ESV_COPYRIGHT,
  ESV_COPYRIGHT_URL,
  ESV_MAX_STORED_VERSES,
  NON_ESV_EDGE_MAX_AGE_SECS,
  getEsvCacheStats,
  handleScriptureRequest,
  resetScriptureProxyState,
  validateScriptureRef,
} from '../api/_scripture.js';

function jsonFetchResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeRequest(query: string, ip = '203.0.113.10'): Request {
  return new Request(`https://notes.foundonthe.net/api/scripture?${query}`, {
    headers: { 'x-forwarded-for': ip },
  });
}

function makeEsvHtmlWithVerses(count: number): string {
  const verses = Array.from(
    { length: count },
    (_, i) => `<b class="verse-num">${i + 1}&nbsp;</b>Verse text ${i + 1}.`,
  ).join(' ');
  return `<p>${verses}</p><p class="copyright">(ESV)</p>`;
}

describe('/api/scripture proxy', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetScriptureProxyState();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('ESV_API_KEY', 'esv-secret-token');
    vi.stubEnv('BIBLE_API_KEY', 'api-bible-secret-key');
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe('reference validation', () => {
    it('accepts canonical single chapters, ranges, verses, single-chapter books, and multi-refs', () => {
      expect(validateScriptureRef('Genesis 1')?.normalizedRef).toBe('Genesis 1');
      expect(validateScriptureRef('Genesis 9-10')?.normalizedRef).toBe('Genesis 9-10');
      expect(validateScriptureRef('Luke 1:1-38')?.normalizedRef).toBe('Luke 1:1-38');
      expect(validateScriptureRef('Exodus 11:1-12:20')?.normalizedRef).toBe('Exodus 11:1-12:20');
      expect(validateScriptureRef('Philemon')?.normalizedRef).toBe('Philemon 1');
      expect(validateScriptureRef('John 3:16; Romans 8:28')?.normalizedRef).toBe(
        'John 3:16; Romans 8:28',
      );
      expect(validateScriptureRef('Psalm 23')?.normalizedRef).toBe('Psalms 23');
      expect(validateScriptureRef('Romans 8:1, 28')?.normalizedRef).toBe('Romans 8:1, 28');
    });

    it('rejects invalid books, out-of-range chapters, oversized spans, and injection attempts with 400', async () => {
      const badRefs = [
        '',
        'FakeBook 1',
        'Genesis 99',
        'Genesis 0',
        'Genesis 1-50',
        'Genesis',
        '../../etc/passwd',
        'John 3:16; drop table notes',
      ];
      for (const ref of badRefs) {
        const res = await GET(makeRequest(`ref=${encodeURIComponent(ref)}&version=ESV`));
        expect(res.status).toBe(400);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
      }
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects unsupported Bible version codes with 400', async () => {
      const res = await GET(makeRequest('ref=Genesis+1&version=ARBITRARY-ID'));
      expect(res.status).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('ESV provider & strict Crossway compliance', () => {
    it('defaults to ESV, sends Authorization: Token header, disables headings/footnotes, strips embedded copyright, and returns copyright + esv.org without fumsToken', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonFetchResponse({
          canonical: 'John 3:16',
          passages: [
            '<p><b class="verse-num">16&nbsp;</b>For God so loved the world...</p><p class="copyright">(<a class="copyright" href="http://www.esv.org">ESV</a>)</p>',
          ],
        }),
      );

      const res = await GET(makeRequest('ref=John+3%3A16'));
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(res.headers.get('X-Scripture-Cache')).toBe('BYPASS');

      const [urlStr, init] = fetchMock.mock.calls[0];
      const upstreamUrl = new URL(urlStr as string);
      expect(upstreamUrl.origin + upstreamUrl.pathname).toBe(
        'https://api.esv.org/v3/passage/html/',
      );
      expect(upstreamUrl.searchParams.get('q')).toBe('John 3:16');
      expect(upstreamUrl.searchParams.get('include-headings')).toBe('false');
      expect(upstreamUrl.searchParams.get('include-footnotes')).toBe('false');
      expect(upstreamUrl.searchParams.get('include-verse-numbers')).toBe('true');
      expect(upstreamUrl.searchParams.get('include-short-copyright')).toBe('true');
      expect((init as RequestInit).headers).toEqual({
        Authorization: 'Token esv-secret-token',
      });

      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toEqual({
        ref: 'John 3:16',
        version: 'ESV',
        html: '<p><b class="verse-num">16&nbsp;</b>For God so loved the world...</p>',
        copyright: ESV_COPYRIGHT,
        copyrightUrl: ESV_COPYRIGHT_URL,
      });
      expect(body.fumsToken).toBeUndefined();
      // Arbitrary lookup must NOT enter the server ESV cache
      expect(getEsvCacheStats().entries).toBe(0);
    });

    it('caches today’s reading-plan chapters keyed by date+ref so the second load makes zero Crossway calls', async () => {
      // Pre-start date Dec 19, 2026 -> Today preview is Day 1 (Genesis 1, Matthew 1)
      const now = Date.UTC(2026, 11, 19, 15, 0, 0);
      fetchMock
        .mockResolvedValueOnce(
          jsonFetchResponse({
            canonical: 'Genesis 1',
            passages: [makeEsvHtmlWithVerses(31)],
          }),
        )
        .mockResolvedValueOnce(
          jsonFetchResponse({
            canonical: 'Matthew 1',
            passages: [makeEsvHtmlWithVerses(25)],
          }),
        );

      const firstGen = await handleScriptureRequest(
        makeRequest('ref=Genesis+1&version=ESV&planDate=2026-12-19'),
        { now },
      );
      expect(firstGen.status).toBe(200);
      expect(firstGen.headers.get('X-Scripture-Cache')).toBe('MISS');

      const secondGen = await handleScriptureRequest(
        makeRequest('ref=Genesis+1&version=ESV&planDate=2026-12-19'),
        { now: now + 60_000 },
      );
      expect(secondGen.status).toBe(200);
      expect(secondGen.headers.get('X-Scripture-Cache')).toBe('HIT');
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const firstMat = await handleScriptureRequest(
        makeRequest('ref=Matthew+1&version=ESV&planDate=2026-12-19'),
        { now: now + 120_000 },
      );
      expect(firstMat.headers.get('X-Scripture-Cache')).toBe('MISS');
      expect(fetchMock).toHaveBeenCalledTimes(2);

      const stats = getEsvCacheStats(now + 120_000);
      expect(stats.entries).toBe(2);
      expect(stats.totalVerses).toBe(56);
      expect(stats.totalVerses).toBeLessThanOrEqual(ESV_MAX_STORED_VERSES);
      expect(stats.keys).toEqual(['2026-12-19::Genesis 1', '2026-12-19::Matthew 1']);

      // Expires after 36h TTL from insertion
      const afterTtl = getEsvCacheStats(now + 120_000 + ESV_CACHE_TTL_MS + 1000);
      expect(afterTtl.entries).toBe(0);
      expect(afterTtl.totalVerses).toBe(0);
    });

    it('enforces the <=500 total stored verses invariant across days via eviction', async () => {
      // Simulate loading plan chapters over multiple active plan days with 200 verses each
      for (let dayOffset = 0; dayOffset < 5; dayOffset++) {
        const now = Date.UTC(2027, 0, 1 + dayOffset, 12, 0, 0);
        const dayNum = dayOffset + 1;
        fetchMock.mockResolvedValueOnce(
          jsonFetchResponse({
            canonical: `Genesis ${dayNum}`,
            passages: [makeEsvHtmlWithVerses(200)],
          }),
        );
        const dateIso = `2027-01-0${dayNum}`;
        const res = await handleScriptureRequest(
          makeRequest(`ref=Genesis+${dayNum}&version=ESV&planDate=${dateIso}`, `198.51.100.${dayNum}`),
          { now },
        );
        expect(res.status).toBe(200);
        const stats = getEsvCacheStats(now);
        expect(stats.totalVerses).toBeLessThanOrEqual(ESV_MAX_STORED_VERSES);
      }
      // At 200 verses per entry, at most 2 entries (400 verses <= 500) can remain cached
      const finalStats = getEsvCacheStats(Date.UTC(2027, 0, 5, 12, 0, 0));
      expect(finalStats.totalVerses).toBeLessThanOrEqual(500);
      expect(finalStats.entries).toBeLessThanOrEqual(2);
    });

    it('falls back to WEB with fallback:true and no-store when Crossway ESV errors or rate-limits', async () => {
      fetchMock
        .mockResolvedValueOnce(new Response('Rate limited', { status: 429 }))
        .mockResolvedValueOnce(
          jsonFetchResponse({
            data: {
              reference: 'Genesis 1',
              content: '<p>In the beginning, God created the heavens and the earth.</p>',
              copyright: 'PUBLIC DOMAIN',
            },
            meta: { fumsToken: 'fums-fallback-tok-1' },
          }),
        );

      const res = await GET(makeRequest('ref=Genesis+1&version=ESV'));
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(res.headers.get('X-Scripture-Cache')).toBe('FALLBACK');

      const body = await res.json();
      expect(body).toEqual({
        ref: 'Genesis 1',
        version: 'WEB',
        html: '<p>In the beginning, God created the heavens and the earth.</p>',
        copyright: 'PUBLIC DOMAIN',
        fumsToken: 'fums-fallback-tok-1',
        fallback: true,
        fallbackFrom: 'ESV',
        fallbackReason: 'ESV unavailable, showing WEB',
      });
    });
  });

  describe('API.Bible provider (WEB/ASV/KJV) & FUMS', () => {
    it('routes WEB/KJV/ASV and legacy IDs to API.Bible with BIBLE_API_KEY, returns fumsToken, and sets <=14d edge cache', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonFetchResponse({
          data: {
            reference: 'John 3:16',
            content: '<p>For God so loved the world...</p>',
            copyright: 'King James Version Public Domain',
          },
          meta: { fumsToken: 'fums-kjv-123' },
        }),
      );

      const res = await GET(makeRequest('ref=John+3%3A16&version=KJV'));
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe(
        `public, s-maxage=${NON_ESV_EDGE_MAX_AGE_SECS}, stale-while-revalidate=86400`,
      );

      const [urlStr, init] = fetchMock.mock.calls[0];
      expect(urlStr).toContain(
        'https://rest.api.bible/v1/bibles/de4e12af7f28f599-01/passages/JHN.3.16?',
      );
      expect((init as RequestInit).headers).toEqual({
        'api-key': 'api-bible-secret-key',
      });

      const body = await res.json();
      expect(body).toEqual({
        ref: 'John 3:16',
        version: 'KJV',
        html: '<p>For God so loved the world...</p>',
        copyright: 'King James Version Public Domain',
        fumsToken: 'fums-kjv-123',
      });
    });

    it('accepts legacy API.Bible IDs and maps them to canonical version codes', async () => {
      fetchMock.mockResolvedValueOnce(
        jsonFetchResponse({
          data: { content: '<p>ASV passage</p>' },
          meta: { fumsToken: 'fums-asv' },
        }),
      );

      const res = await GET(makeRequest('ref=Psalm+23&version=06125adad2d5898a-01'));
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.version).toBe('ASV');
      expect(body.fumsToken).toBe('fums-asv');
    });
  });

  describe('per-IP rate limiting', () => {
    it('blocks an abusive IP with 429 so one visitor cannot exhaust Crossway quota', async () => {
      const now = Date.UTC(2027, 2, 10, 10, 0, 0);
      fetchMock.mockImplementation(async () =>
        jsonFetchResponse({
          canonical: 'John 3:16',
          passages: ['<p><b class="verse-num">16</b>For God so loved...</p>'],
        }),
      );

      for (let i = 0; i < 40; i++) {
        const res = await handleScriptureRequest(
          makeRequest('ref=John+3%3A16&version=ESV', '192.0.2.99'),
          { now: now + i * 100 },
        );
        expect(res.status).toBe(200);
      }

      const blocked = await handleScriptureRequest(
        makeRequest('ref=John+3%3A16&version=ESV', '192.0.2.99'),
        { now: now + 5000 },
      );
      expect(blocked.status).toBe(429);
      expect(blocked.headers.get('Retry-After')).toBeTruthy();

      // A different IP is still served normally
      const otherIp = await handleScriptureRequest(
        makeRequest('ref=John+3%3A16&version=ESV', '192.0.2.100'),
        { now: now + 5000 },
      );
      expect(otherIp.status).toBe(200);
    });
  });
});
