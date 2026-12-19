import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET } from '../api/scripture.js';
import { FIREBASE_JWKS_URL } from '../api/_firebaseAuth.js';
import {
  ESV_CACHE_TTL_MS,
  ESV_COPYRIGHT,
  ESV_COPYRIGHT_URL,
  ESV_MAX_STORED_VERSES,
  NON_ESV_MAX_AGE_SECS,
  PER_IP_MAX_PER_MIN,
  PER_USER_MAX_PER_MIN,
  expandSegmentToChapterChunks,
  getEsvCacheStats,
  handleScriptureRequest,
  resetScriptureProxyState,
  validateScriptureRef,
} from '../api/_scripture.js';

const TEST_PROJECT_ID = 'sermon-notes-64407';
const TEST_KID = 'test-key-id-1';

// Real ephemeral RSA keypair for cryptographic RS256 Firebase ID token testing
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicJwk = {
  ...publicKey.export({ format: 'jwk' }),
  kid: TEST_KID,
  alg: 'RS256',
  use: 'sig',
};

function createSignedFirebaseJwt(overrides: {
  uid?: string;
  aud?: string;
  iss?: string;
  exp?: number;
  iat?: number;
  auth_time?: number;
  signInProvider?: string;
  kid?: string;
  alg?: string;
  tamperSignature?: boolean;
  now?: number;
} = {}): string {
  const nowSec = Math.floor((overrides.now ?? Date.now()) / 1000);
  const header = {
    alg: overrides.alg ?? 'RS256',
    typ: 'JWT',
    kid: overrides.kid ?? TEST_KID,
  };
  const payload = {
    aud: overrides.aud ?? TEST_PROJECT_ID,
    iss: overrides.iss ?? `https://securetoken.google.com/${TEST_PROJECT_ID}`,
    sub: overrides.uid ?? 'user-andre-1',
    user_id: overrides.uid ?? 'user-andre-1',
    email: 'andre@church.org',
    iat: overrides.iat ?? nowSec - 10,
    auth_time: overrides.auth_time ?? nowSec - 10,
    exp: overrides.exp ?? nowSec + 3600,
    firebase: {
      sign_in_provider: overrides.signInProvider ?? 'password',
    },
  };

  const headerB64 = Buffer.from(JSON.stringify(header)).toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = cryptoSign('RSA-SHA256', Buffer.from(signingInput, 'utf8'), privateKey);
  if (overrides.tamperSignature) {
    sig[0] = sig[0] ^ 0xff;
  }
  return `${signingInput}.${sig.toString('base64url')}`;
}

function jsonFetchResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function makeRequest(
  query: string,
  options: { ip?: string; token?: string | null; uid?: string; now?: number } = {},
): Request {
  const headers: Record<string, string> = {
    'x-forwarded-for': options.ip ?? '203.0.113.10',
  };
  if (options.token !== null) {
    const jwt =
      options.token ?? createSignedFirebaseJwt({ uid: options.uid, now: options.now });
    headers.Authorization = `Bearer ${jwt}`;
  }
  return new Request(`https://notes.foundonthe.net/api/scripture?${query}`, { headers });
}

function makeEsvHtmlWithVerses(count: number): string {
  const verses = Array.from(
    { length: count },
    (_, i) => `<b class="verse-num">${i + 1}&nbsp;</b>Verse text ${i + 1}.`,
  ).join(' ');
  return `<p>${verses}</p><p class="copyright">(ESV)</p>`;
}

describe('/api/scripture proxy', () => {
  let upstreamFetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;
  let fetchRouter: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetScriptureProxyState();
    upstreamFetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
    fetchRouter = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === FIREBASE_JWKS_URL) {
        return jsonFetchResponse({ keys: [publicJwk] }, 200, {
          'cache-control': 'public, max-age=3600',
        });
      }
      return upstreamFetchMock(url, init);
    });
    vi.stubGlobal('fetch', fetchRouter);
    vi.stubEnv('ESV_API_KEY', 'esv-secret-token');
    vi.stubEnv('BIBLE_API_KEY', 'api-bible-secret-key');
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', TEST_PROJECT_ID);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe('Firebase ID token authentication hardening (no anonymous access)', () => {
    it('rejects missing Authorization header with 401 and makes zero upstream calls', async () => {
      const res = await GET(makeRequest('ref=Genesis+1&version=ESV', { token: null }));
      expect(res.status).toBe(401);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(upstreamFetchMock).not.toHaveBeenCalled();
    });

    it('rejects expired, wrong-project, tampered, and anonymous Firebase tokens with 401', async () => {
      const now = Date.UTC(2027, 0, 5, 12, 0, 0);
      const invalidTokens = [
        'not-a-jwt',
        createSignedFirebaseJwt({ exp: Math.floor(now / 1000) - 60, now }),
        createSignedFirebaseJwt({ aud: 'wrong-project', now }),
        createSignedFirebaseJwt({ iss: 'https://securetoken.google.com/wrong-project', now }),
        createSignedFirebaseJwt({ tamperSignature: true, now }),
        createSignedFirebaseJwt({ signInProvider: 'anonymous', now }),
      ];

      for (let i = 0; i < invalidTokens.length; i++) {
        const res = await handleScriptureRequest(
          makeRequest('ref=Genesis+1&version=ESV', {
            token: invalidTokens[i],
            ip: `198.51.100.${i + 1}`,
          }),
          { now },
        );
        expect(res.status).toBe(401);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
      }
      expect(upstreamFetchMock).not.toHaveBeenCalled();
    });
  });

  describe('reference validation & multi-chapter range support', () => {
    it('accepts canonical single chapters, multi-chapter ranges (e.g. Isaiah 40-41:20), verses, single-chapter books, and multi-refs', () => {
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

      const isa = validateScriptureRef('Isaiah 40-41:20');
      expect(isa).not.toBeNull();
      expect(isa?.normalizedRef).toBe('Isaiah 40-41:20');
      expect(isa?.totalChapters).toBe(2);
      expect(isa?.segments[0].osisId).toBe('ISA.40.1-ISA.41.20');

      const chunks = expandSegmentToChapterChunks(isa!.segments[0]);
      expect(chunks.map((c) => c.normalized)).toEqual(['Isaiah 40', 'Isaiah 41:1-20']);
      expect(chunks.map((c) => c.osisId)).toEqual(['ISA.40', 'ISA.41.1-ISA.41.20']);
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
      expect(upstreamFetchMock).not.toHaveBeenCalled();
    });

    it('rejects unsupported Bible version codes with 400', async () => {
      const res = await GET(makeRequest('ref=Genesis+1&version=ARBITRARY-ID'));
      expect(res.status).toBe(400);
      expect(upstreamFetchMock).not.toHaveBeenCalled();
    });

    it('degrades gracefully per-chapter on ESV when a multi-chapter range fails single-shot', async () => {
      upstreamFetchMock
        .mockResolvedValueOnce(new Response('Bad Request', { status: 400 }))
        .mockResolvedValueOnce(
          jsonFetchResponse({
            canonical: 'Isaiah 40',
            passages: ['<p><b class="verse-num">1</b>Comfort, comfort my people...</p>'],
          }),
        )
        .mockResolvedValueOnce(
          jsonFetchResponse({
            canonical: 'Isaiah 41:1-20',
            passages: ['<p><b class="verse-num">1</b>Listen to me in silence...</p>'],
          }),
        );

      const res = await GET(makeRequest('ref=Isaiah+40-41%3A20&version=ESV'));
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.version).toBe('ESV');
      expect(body.ref).toBe('Isaiah 40-41:20');
      expect(body.html).toContain('<h4>Isaiah 40</h4>');
      expect(body.html).toContain('Comfort, comfort my people...');
      expect(body.html).toContain('<h4>Isaiah 41:1-20</h4>');
      expect(body.html).toContain('Listen to me in silence...');
    });

    it('degrades gracefully per-chapter on API.Bible (WEB) when mixed OSIS range 404s', async () => {
      upstreamFetchMock
        .mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
        .mockResolvedValueOnce(
          jsonFetchResponse({
            data: { content: '<p>Comfort ye...</p>', copyright: 'WEB Public Domain' },
            meta: { fumsToken: 'fums-ch-40' },
          }),
        )
        .mockResolvedValueOnce(
          jsonFetchResponse({
            data: { content: '<p>Keep silence before me...</p>', copyright: 'WEB Public Domain' },
            meta: { fumsToken: 'fums-ch-41' },
          }),
        );

      const res = await GET(makeRequest('ref=Isaiah+40-41%3A20&version=WEB'));
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.version).toBe('WEB');
      expect(body.html).toContain('<h4>Isaiah 40</h4>');
      expect(body.html).toContain('Comfort ye...');
      expect(body.html).toContain('<h4>Isaiah 41:1-20</h4>');
      expect(body.html).toContain('Keep silence before me...');
      expect(body.fumsToken).toBe('fums-ch-40');
    });
  });

  describe('ESV provider & strict Crossway compliance', () => {
    it('defaults to ESV, sends Authorization: Token header, disables headings/footnotes, strips embedded copyright, and returns copyright + esv.org without fumsToken', async () => {
      upstreamFetchMock.mockResolvedValueOnce(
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
      expect(res.headers.get('Vary')).toBe('Authorization');
      expect(res.headers.get('X-Scripture-Cache')).toBe('BYPASS');

      const [urlStr, init] = upstreamFetchMock.mock.calls[0];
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
      expect(getEsvCacheStats().entries).toBe(0);
    });

    it('caches today’s reading-plan chapters keyed by date+ref so the second load makes zero Crossway calls', async () => {
      const now = Date.UTC(2026, 11, 19, 15, 0, 0);
      upstreamFetchMock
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
        makeRequest('ref=Genesis+1&version=ESV&planDate=2026-12-19', { now }),
        { now },
      );
      expect(firstGen.status).toBe(200);
      expect(firstGen.headers.get('X-Scripture-Cache')).toBe('MISS');

      const secondGen = await handleScriptureRequest(
        makeRequest('ref=Genesis+1&version=ESV&planDate=2026-12-19', { now: now + 60_000 }),
        { now: now + 60_000 },
      );
      expect(secondGen.status).toBe(200);
      expect(secondGen.headers.get('X-Scripture-Cache')).toBe('HIT');
      expect(upstreamFetchMock).toHaveBeenCalledTimes(1);

      const firstMat = await handleScriptureRequest(
        makeRequest('ref=Matthew+1&version=ESV&planDate=2026-12-19', { now: now + 120_000 }),
        { now: now + 120_000 },
      );
      expect(firstMat.headers.get('X-Scripture-Cache')).toBe('MISS');
      expect(upstreamFetchMock).toHaveBeenCalledTimes(2);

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
      for (let dayOffset = 0; dayOffset < 5; dayOffset++) {
        const now = Date.UTC(2027, 0, 1 + dayOffset, 12, 0, 0);
        const dayNum = dayOffset + 1;
        upstreamFetchMock.mockResolvedValueOnce(
          jsonFetchResponse({
            canonical: `Genesis ${dayNum}`,
            passages: [makeEsvHtmlWithVerses(200)],
          }),
        );
        const dateIso = `2027-01-0${dayNum}`;
        const res = await handleScriptureRequest(
          makeRequest(`ref=Genesis+${dayNum}&version=ESV&planDate=${dateIso}`, {
            ip: `198.51.100.${dayNum}`,
            uid: `user-${dayNum}`,
            now,
          }),
          { now },
        );
        expect(res.status).toBe(200);
        const stats = getEsvCacheStats(now);
        expect(stats.totalVerses).toBeLessThanOrEqual(ESV_MAX_STORED_VERSES);
      }
      const finalStats = getEsvCacheStats(Date.UTC(2027, 0, 5, 12, 0, 0));
      expect(finalStats.totalVerses).toBeLessThanOrEqual(500);
      expect(finalStats.entries).toBeLessThanOrEqual(2);
    });

    it('falls back to WEB with fallback:true and no-store when Crossway ESV errors or rate-limits', async () => {
      upstreamFetchMock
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
    it('routes WEB/KJV/ASV and legacy IDs to API.Bible with BIBLE_API_KEY, returns fumsToken, and sets private <=14d cache', async () => {
      upstreamFetchMock.mockResolvedValueOnce(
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
      expect(res.headers.get('Cache-Control')).toBe(`private, max-age=${NON_ESV_MAX_AGE_SECS}`);
      expect(res.headers.get('Vary')).toBe('Authorization');

      const [urlStr, init] = upstreamFetchMock.mock.calls[0];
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
      upstreamFetchMock.mockResolvedValueOnce(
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

  describe('per-user and per-IP rate limiting', () => {
    it('enforces per-user rate limit across rotating IPs', async () => {
      const now = Date.UTC(2027, 2, 10, 10, 0, 0);
      upstreamFetchMock.mockImplementation(async () =>
        jsonFetchResponse({
          canonical: 'John 3:16',
          passages: ['<p><b class="verse-num">16</b>For God so loved...</p>'],
        }),
      );

      for (let i = 0; i < PER_USER_MAX_PER_MIN; i++) {
        const res = await handleScriptureRequest(
          makeRequest('ref=John+3%3A16&version=ESV', {
            ip: `192.0.2.${(i % 200) + 1}`,
            uid: 'heavy-user',
            now: now + i * 100,
          }),
          { now: now + i * 100 },
        );
        expect(res.status).toBe(200);
      }

      const blockedUser = await handleScriptureRequest(
        makeRequest('ref=John+3%3A16&version=ESV', {
          ip: '198.51.100.250',
          uid: 'heavy-user',
          now: now + 5000,
        }),
        { now: now + 5000 },
      );
      expect(blockedUser.status).toBe(429);
      expect(blockedUser.headers.get('Retry-After')).toBeTruthy();

      // Another user is unaffected
      const otherUser = await handleScriptureRequest(
        makeRequest('ref=John+3%3A16&version=ESV', {
          ip: '198.51.100.251',
          uid: 'other-user',
          now: now + 5000,
        }),
        { now: now + 5000 },
      );
      expect(otherUser.status).toBe(200);
    });

    it('enforces per-IP rate limit across multiple users', async () => {
      const now = Date.UTC(2027, 2, 11, 10, 0, 0);
      upstreamFetchMock.mockImplementation(async () =>
        jsonFetchResponse({
          canonical: 'John 3:16',
          passages: ['<p><b class="verse-num">16</b>For God so loved...</p>'],
        }),
      );

      for (let i = 0; i < PER_IP_MAX_PER_MIN; i++) {
        const res = await handleScriptureRequest(
          makeRequest('ref=John+3%3A16&version=ESV', {
            ip: '203.0.113.99',
            uid: `shared-ip-user-${i}`,
            now: now + i * 100,
          }),
          { now: now + i * 100 },
        );
        expect(res.status).toBe(200);
      }

      const blockedIp = await handleScriptureRequest(
        makeRequest('ref=John+3%3A16&version=ESV', {
          ip: '203.0.113.99',
          uid: 'brand-new-user',
          now: now + 5000,
        }),
        { now: now + 5000 },
      );
      expect(blockedIp.status).toBe(429);
      expect(blockedIp.headers.get('Retry-After')).toBeTruthy();
    });
  });
});
