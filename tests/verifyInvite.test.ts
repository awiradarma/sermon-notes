import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  handleVerifyInviteRequest,
  hashInviteCode,
  resetInviteRateLimit,
} from '../api/auth/verify-invite.js';

function makePost(body: unknown, ip = '203.0.113.5'): Request {
  return new Request('https://notes.foundonthe.net/api/auth/verify-invite', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': ip,
    },
    body: JSON.stringify(body),
  });
}

describe('/api/auth/verify-invite', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    resetInviteRateLimit();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('VITE_FIREBASE_PROJECT_ID', 'sermon-notes-64407');
    vi.stubEnv('INVITE_CODE_HASH', '');
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('validates a submitted invite code against the hashed Firestore doc (case-insensitive & trimmed)', async () => {
    const expectedHash = hashInviteCode('Grace-2027');
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          fields: { active: { booleanValue: true } },
        }),
        { status: 200 },
      ),
    );

    const res = await handleVerifyInviteRequest(makePost({ code: '  grace-2027  ' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ valid: true, codeHash: expectedHash });
    expect(fetchMock.mock.calls[0][0]).toContain(`/documents/inviteCodes/${expectedHash}`);
  });

  it('rejects inactive, unknown, or empty invite codes', async () => {
    const emptyRes = await handleVerifyInviteRequest(makePost({ code: '   ' }));
    expect(emptyRes.status).toBe(400);

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ fields: { active: { booleanValue: false } } }), { status: 200 }),
    );
    const inactiveRes = await handleVerifyInviteRequest(makePost({ code: 'old-code' }));
    expect(inactiveRes.status).toBe(403);

    fetchMock.mockResolvedValueOnce(new Response('Not Found', { status: 404 }));
    const unknownRes = await handleVerifyInviteRequest(makePost({ code: 'wrong-code' }));
    expect(unknownRes.status).toBe(403);
  });

  it('supports rotatable server-side INVITE_CODE_HASH env var', async () => {
    vi.stubEnv('INVITE_CODE_HASH', hashInviteCode('church-secret'));
    const res = await handleVerifyInviteRequest(makePost({ code: 'CHURCH-SECRET' }));
    expect(res.status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rate-limits brute-force attempts per IP with 429', async () => {
    const now = Date.UTC(2027, 0, 1, 12, 0, 0);
    fetchMock.mockResolvedValue(new Response('Not Found', { status: 404 }));

    for (let i = 0; i < 10; i++) {
      const res = await handleVerifyInviteRequest(
        makePost({ code: `guess-${i}` }, '198.51.100.77'),
        { now: now + i * 1000 },
      );
      expect(res.status).toBe(403);
    }

    const blocked = await handleVerifyInviteRequest(
      makePost({ code: 'guess-11' }, '198.51.100.77'),
      { now: now + 15_000 },
    );
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('Retry-After')).toBeTruthy();
  });
});
