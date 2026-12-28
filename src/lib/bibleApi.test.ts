import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockAuthState = vi.hoisted(() => ({
  currentUser: null as null | {
    uid: string;
    getIdToken: ReturnType<typeof vi.fn>;
  },
}));

vi.mock('./firebase', () => ({
  auth: mockAuthState,
}));

import {
  ESV_SESSION_CACHE_MAX,
  fetchBibleText,
  fetchBiblePassage,
  clearBiblePassageCache,
  getPreferredBibleVersion,
  normalizeBibleVersion,
  normalizeStoredBibleVersion,
  reportFums,
} from './bibleApi';

const okResponse = (body: unknown) =>
  ({ ok: true, status: 200, statusText: 'OK', json: async () => body }) as Response;

describe('bibleApi (authenticated scripture proxy client)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let sendBeaconMock: ReturnType<typeof vi.fn>;
  let getIdTokenMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    clearBiblePassageCache();
    localStorage.clear();
    getIdTokenMock = vi.fn().mockResolvedValue('firebase-id-token-1');
    mockAuthState.currentUser = {
      uid: 'u1',
      getIdToken: getIdTokenMock,
    };
    fetchMock = vi.fn();
    sendBeaconMock = vi.fn().mockReturnValue(true);
    vi.stubGlobal('fetch', fetchMock);
    Object.defineProperty(navigator, 'sendBeacon', {
      value: sendBeaconMock,
      configurable: true,
      writable: true,
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('defaults to ESV when localStorage has no saved preference and maps legacy stored versions to WEB', () => {
    expect(getPreferredBibleVersion()).toBe('ESV');
    expect(normalizeBibleVersion(null)).toBe('ESV');
    expect(normalizeBibleVersion('9879dbb7cfe39e4d-01')).toBe('WEB');
    expect(normalizeBibleVersion('06125adad2d5898a-01')).toBe('ASV');
    expect(normalizeBibleVersion('de4e12af7f28f599-01')).toBe('KJV');
    // Pre-v1.8 stored notes with null bibleVersion were saved in WEB
    expect(normalizeStoredBibleVersion(null)).toBe('WEB');
    expect(normalizeStoredBibleVersion('06125adad2d5898a-01')).toBe('ASV');
  });

  it('does not call /api/scripture when signed out (no anonymous access)', async () => {
    mockAuthState.currentUser = null;
    const res = await fetchBibleText('Genesis 1');
    expect(res).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends Authorization: Bearer Firebase ID token on /api/scripture requests and defaults to ESV', async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse({
        ref: 'Genesis 1',
        version: 'ESV',
        html: '<p>In the beginning, God created the heavens and the earth.</p>',
        copyright: 'ESV Copyright',
        copyrightUrl: 'https://www.esv.org',
      }),
    );

    const res = await fetchBibleText('Genesis 1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/scripture?ref=Genesis+1&version=ESV');
    expect(fetchMock.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        headers: { Authorization: 'Bearer firebase-id-token-1' },
        signal: expect.any(AbortSignal),
      }),
    );
    expect(res).toEqual({
      ref: 'Genesis 1',
      version: 'ESV',
      html: '<p>In the beginning, God created the heavens and the earth.</p>',
      copyright: 'ESV Copyright',
      copyrightUrl: 'https://www.esv.org',
    });
    expect(sendBeaconMock).not.toHaveBeenCalled();
  });

  it('retries once with a force-refreshed ID token on 401', async () => {
    getIdTokenMock
      .mockResolvedValueOnce('stale-token')
      .mockResolvedValueOnce('fresh-token');
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 401, statusText: 'Unauthorized' } as Response)
      .mockResolvedValueOnce(
        okResponse({
          ref: 'Isaiah 40-41:20',
          version: 'ESV',
          html: '<p>Comfort, comfort my people...</p>',
          copyright: 'ESV Copyright',
          copyrightUrl: 'https://www.esv.org',
        }),
      );

    const res = await fetchBibleText('Isaiah 40-41:20');
    expect(res?.html).toBe('<p>Comfort, comfort my people...</p>');
    expect(getIdTokenMock).toHaveBeenNthCalledWith(1, false);
    expect(getIdTokenMock).toHaveBeenNthCalledWith(2, true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1]).toEqual(
      expect.objectContaining({
        headers: { Authorization: 'Bearer fresh-token' },
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it('respects saved user translation preference (including legacy API.Bible IDs)', async () => {
    localStorage.setItem('preferredBibleId', 'de4e12af7f28f599-01');
    fetchMock.mockResolvedValueOnce(
      okResponse({
        ref: 'John 3:16',
        version: 'KJV',
        html: '<p>For God so loved the world...</p>',
        copyright: 'KJV Public Domain',
        fumsToken: 'tok-kjv-1',
      }),
    );

    const res = await fetchBibleText('John 3:16');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/scripture?ref=John+3%3A16&version=KJV');
    expect(res?.version).toBe('KJV');
    expect(sendBeaconMock).toHaveBeenCalledWith(
      'https://fums.api.bible/f3?t=tok-kjv-1',
    );
  });

  it('caches non-ESV passages in memory and still reports FUMS on cache hits', async () => {
    localStorage.setItem('preferredBibleId', 'WEB');
    fetchMock.mockResolvedValueOnce(
      okResponse({
        ref: 'Genesis 1',
        version: 'WEB',
        html: '<p>In the beginning...</p>',
        copyright: 'WEB Public Domain',
        fumsToken: 'tok-web-1',
      }),
    );

    const reading = {
      book: 'Genesis',
      osis: 'GEN',
      chapterStart: 1,
      chapterEnd: 1,
      label: 'Genesis 1',
    };

    const first = await fetchBiblePassage(reading, { planDate: '2027-01-01' });
    const second = await fetchBiblePassage(reading, { planDate: '2027-01-01' });

    expect(first?.html).toBe('<p>In the beginning...</p>');
    expect(second?.html).toBe('<p>In the beginning...</p>');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sendBeaconMock).toHaveBeenCalledTimes(2);
  });

  it('passes through fallback metadata when ESV falls back to WEB and reports WEB FUMS', async () => {
    fetchMock.mockResolvedValueOnce(
      okResponse({
        ref: 'Genesis 1',
        version: 'WEB',
        html: '<p>WEB fallback text</p>',
        copyright: 'WEB Public Domain',
        fumsToken: 'tok-fallback-1',
        fallback: true,
        fallbackFrom: 'ESV',
        fallbackReason: 'ESV unavailable, showing WEB',
      }),
    );

    const res = await fetchBibleText('Genesis 1');
    expect(res?.fallback).toBe(true);
    expect(res?.version).toBe('WEB');
    expect(res?.fallbackReason).toBe('ESV unavailable, showing WEB');
    expect(sendBeaconMock).toHaveBeenCalledWith(
      'https://fums.api.bible/f3?t=tok-fallback-1',
    );
  });

  it('aborts and returns null when /api/scripture exceeds client timeout (never hangs forever)', async () => {
    fetchMock.mockImplementationOnce(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        }),
    );

    const res = await fetchBibleText('Genesis 1', { timeoutMs: 25 });
    expect(res).toBeNull();
  });

  it('uses window.fums when available', () => {
    const fumsSpy = vi.fn();
    (window as Window & { fums?: (action: string, token: string) => void }).fums = fumsSpy;
    reportFums('tok-window');
    expect(fumsSpy).toHaveBeenCalledWith('trackView', 'tok-window');
    expect(sendBeaconMock).not.toHaveBeenCalled();
    delete (window as Window & { fums?: (action: string, token: string) => void }).fums;
  });

  it('caches ESV in a bounded 5-passage in-memory LRU, serves offline hits with zero fetch, never writes to localStorage/sessionStorage, and clears on sign-out / UID switch', async () => {
    const origOnLine = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');
    const lsSetSpy = vi.spyOn(Storage.prototype, 'setItem');
    const esvOk = (ref: string) =>
      okResponse({
        ref,
        version: 'ESV',
        html: `<p>ESV text for ${ref}</p>`,
        copyright: 'ESV Copyright',
        copyrightUrl: 'https://www.esv.org',
      });

    try {
      expect(ESV_SESSION_CACHE_MAX).toBe(5);
      // Load 5 distinct ESV passages online
      for (let i = 1; i <= 5; i++) {
        fetchMock.mockResolvedValueOnce(esvOk(`Psalm ${i}:1`));
        const res = await fetchBibleText(`Psalm ${i}:1`, { version: 'ESV' });
        expect(res?.html).toBe(`<p>ESV text for Psalm ${i}:1</p>`);
      }
      expect(fetchMock).toHaveBeenCalledTimes(5);
      // Zero persistent storage writes for ESV text
      expect(lsSetSpy).not.toHaveBeenCalled();

      // Promote Psalm 1:1 (normalized whitespace/case) -> cache hit, zero fetch
      const promoted = await fetchBibleText('  psalm   1:1 ', { version: 'ESV' });
      expect(promoted?.html).toBe('<p>ESV text for Psalm 1:1</p>');
      expect(fetchMock).toHaveBeenCalledTimes(5);

      // Load 6th passage -> evicts LRU (Psalm 2:1), keeps Psalm 1:1
      fetchMock.mockResolvedValueOnce(esvOk('Psalm 6:1'));
      await fetchBibleText('Psalm 6:1', { version: 'ESV' });
      expect(fetchMock).toHaveBeenCalledTimes(6);

      // Switch offline: Psalm 1:1 & Psalm 6:1 hit cache with ZERO fetch; evicted Psalm 2:1 misses cleanly with ZERO fetch and ZERO error log
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
      const errSpy = vi.mocked(console.error);
      errSpy.mockClear();

      const offlineHit1 = await fetchBibleText('Psalm 1:1', { version: 'ESV' });
      const offlineHit6 = await fetchBibleText('Psalm 6:1', { version: 'ESV' });
      const offlineMissEvicted = await fetchBibleText('Psalm 2:1', { version: 'ESV' });

      expect(offlineHit1?.html).toBe('<p>ESV text for Psalm 1:1</p>');
      expect(offlineHit6?.html).toBe('<p>ESV text for Psalm 6:1</p>');
      expect(offlineMissEvicted).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(6);
      expect(errSpy).not.toHaveBeenCalled();
      expect(lsSetSpy).not.toHaveBeenCalled();

      // UID switch clears ESV cache immediately
      mockAuthState.currentUser = { uid: 'u2', getIdToken: getIdTokenMock };
      expect(await fetchBibleText('Psalm 1:1', { version: 'ESV' })).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(6);

      // Re-populate for u2 online, then sign-out clears cache
      delete (navigator as { onLine?: boolean }).onLine;
      if (origOnLine) Object.defineProperty(Navigator.prototype, 'onLine', origOnLine);
      fetchMock.mockResolvedValueOnce(esvOk('Romans 8:1'));
      expect((await fetchBibleText('Romans 8:1', { version: 'ESV' }))?.html).toContain('Romans 8:1');

      mockAuthState.currentUser = null;
      expect(await fetchBibleText('Romans 8:1', { version: 'ESV' })).toBeNull();
      mockAuthState.currentUser = { uid: 'u2', getIdToken: getIdTokenMock };
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
      expect(await fetchBibleText('Romans 8:1', { version: 'ESV' })).toBeNull();
    } finally {
      delete (navigator as { onLine?: boolean }).onLine;
      if (origOnLine) Object.defineProperty(Navigator.prototype, 'onLine', origOnLine);
    }
  });
});
