import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { clearDriveCache, DEFAULT_DAILY_DEVOTION_FOLDER_ID } from '../api/plan-days/_drive';
import { GET as getIndex } from '../api/plan-days/index';
import { GET as getDate } from '../api/plan-days/[date]';
import { GET as getAudio, HEAD as headAudio } from '../api/plan-days/audio/[fileId]';

describe('Vercel Google Drive proxy (/api/plan-days/*)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const origKey = process.env.GOOGLE_DRIVE_API_KEY;
  const origFolder = process.env.DAILY_DEVOTION_FOLDER_ID;

  beforeEach(() => {
    clearDriveCache();
    process.env.GOOGLE_DRIVE_API_KEY = 'test-drive-key';
    delete process.env.DAILY_DEVOTION_FOLDER_ID;
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (origKey === undefined) delete process.env.GOOGLE_DRIVE_API_KEY;
    else process.env.GOOGLE_DRIVE_API_KEY = origKey;
    if (origFolder === undefined) delete process.env.DAILY_DEVOTION_FOLDER_ID;
    else process.env.DAILY_DEVOTION_FOLDER_ID = origFolder;
  });

  it('serves index.json from the DailyDevotion folder', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ files: [{ id: 'file_index_12345', name: 'index.json' }] }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ planId: 'two-year-volume-1', days: [{ date: '2027-01-01', day: 1 }] }), {
          status: 200,
        }),
      );

    const res = await getIndex();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { days: unknown[] };
    expect(body.days).toHaveLength(1);
    expect(fetchMock.mock.calls[0][0]).toContain(DEFAULT_DAILY_DEVOTION_FOLDER_ID);
  });

  it('serves YYYY-MM-DD.json and rewrites podcast.audioUrl to /api/plan-days/audio/[fileId]', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ files: [{ id: 'file_day1_12345', name: '2027-01-01.json' }] }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            date: '2027-01-01',
            day: 1,
            podcast: {
              title: 'Day 1',
              audioFileId: '1KMvncSb4PMjLdpAVuA13JwlzSxWJVb_a',
              audioUrl: 'https://drive.google.com/uc?export=download&id=1KMvncSb4PMjLdpAVuA13JwlzSxWJVb_a',
              durationSecs: 367,
            },
          }),
          { status: 200 },
        ),
      );

    const res = await getDate(new Request('https://notes.foundonthe.net/api/plan-days/2027-01-01'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { podcast: { audioUrl: string; fallbackUrl?: string } };
    expect(body.podcast.audioUrl).toBe('/api/plan-days/audio/1KMvncSb4PMjLdpAVuA13JwlzSxWJVb_a');
    expect(body.podcast.fallbackUrl).toBeUndefined();
  });

  it('rejects invalid date formats on /api/plan-days/[date]', async () => {
    const res = await getDate(new Request('https://notes.foundonthe.net/api/plan-days/not-a-date'));
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('blocks arbitrary Drive file IDs outside the DailyDevotion folder via folder-scoped files.list', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          files: [
            {
              id: '1KMvncSb4PMjLdpAVuA13JwlzSxWJVb_a',
              name: '2027-01-01-day-001.mp3',
              size: '3500000',
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const res = await getAudio(
      new Request('https://notes.foundonthe.net/api/plan-days/audio/arbitrary_external_file_id'),
    );
    expect(res.status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1); // Only folder list; never fetches media
    const listUrl = new URL(fetchMock.mock.calls[0][0] as string);
    expect(listUrl.searchParams.get('q')).toContain(`'${DEFAULT_DAILY_DEVOTION_FOLDER_ID}' in parents`);
  });

  it('blocks .mp3 files inside DailyDevotion that do not match YYYY-MM-DD-day-NNN.mp3', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          files: [
            {
              id: '1KMvncSb4PMjLdpAVuA13JwlzSxWJVb_a',
              name: 'random-audio-draft.mp3',
              size: '12345',
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const res = await getAudio(
      new Request('https://notes.foundonthe.net/api/plan-days/audio/1KMvncSb4PMjLdpAVuA13JwlzSxWJVb_a'),
    );
    expect(res.status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('streams validated MP3 directly with Range header passthrough (206 Partial Content) and caches folder listing', async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([0x49, 0x44, 0x33]));
        controller.close();
      },
    });

    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            files: [
              {
                id: '1KMvncSb4PMjLdpAVuA13JwlzSxWJVb_a',
                name: '2027-01-01-day-001.mp3',
                size: '3500000',
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(stream, {
          status: 206,
          headers: {
            'Content-Range': 'bytes 0-2/3500000',
            'Content-Length': '3',
          },
        }),
      );

    const res = await getAudio(
      new Request('https://notes.foundonthe.net/api/plan-days/audio/1KMvncSb4PMjLdpAVuA13JwlzSxWJVb_a', {
        headers: { Range: 'bytes=0-2' },
      }),
    );

    expect(res.status).toBe(206);
    expect(res.headers.get('Content-Type')).toBe('audio/mpeg');
    expect(res.headers.get('Accept-Ranges')).toBe('bytes');
    expect(res.headers.get('Content-Range')).toBe('bytes 0-2/3500000');
    // Verify true stream passthrough via drive.usercontent.google.com
    expect(res.body).toBe(stream);
    expect(fetchMock.mock.calls[1][0]).toContain('drive.usercontent.google.com/download');
    expect(fetchMock.mock.calls[1][1].headers.Range).toBe('bytes=0-2');

    // Subsequent HEAD call reuses the 60s cached folder listing (no extra Drive list call)
    const headRes = await headAudio(
      new Request('https://notes.foundonthe.net/api/plan-days/audio/1KMvncSb4PMjLdpAVuA13JwlzSxWJVb_a', {
        method: 'HEAD',
      }),
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('Content-Length')).toBe('3500000');
    expect(headRes.headers.get('Accept-Ranges')).toBe('bytes');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('rate-limits abusive Drive proxy traffic per IP with 429', async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ files: [] }), { status: 200 }));
    for (let i = 0; i < 60; i++) {
      const res = await getDate(
        new Request('https://notes.foundonthe.net/api/plan-days/2027-01-01', {
          headers: { 'x-forwarded-for': '203.0.113.55' },
        }),
      );
      expect(res.status).toBe(404);
    }
    const blocked = await getDate(
      new Request('https://notes.foundonthe.net/api/plan-days/2027-01-01', {
        headers: { 'x-forwarded-for': '203.0.113.55' },
      }),
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBeTruthy();
  });
});
