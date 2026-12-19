import { createHash, timingSafeEqual } from 'node:crypto';
import { getFirebaseProjectId } from '../_firebaseAuth.js';

const RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_ATTEMPTS_PER_IP = 10;
const HEX_SHA256_RE = /^[a-f0-9]{64}$/;

const attemptTimestampsByIp = new Map<string, number[]>();

export function resetInviteRateLimit(): void {
  attemptTimestampsByIp.clear();
}

export function hashInviteCode(rawCode: string): string {
  const normalized = rawCode.trim().toLowerCase();
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

function getClientIp(request: Request): string {
  const xff = request.headers.get('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get('x-real-ip')?.trim();
  return realIp || 'unknown';
}

function checkInviteRateLimit(ip: string, now: number): { allowed: boolean; retryAfterSecs: number } {
  const cutoff = now - RATE_WINDOW_MS;
  const recent = (attemptTimestampsByIp.get(ip) || []).filter((ts) => ts > cutoff);
  if (recent.length >= MAX_ATTEMPTS_PER_IP) {
    attemptTimestampsByIp.set(ip, recent);
    const oldest = recent[0] ?? now;
    const retryAfterSecs = Math.max(1, Math.ceil((oldest + RATE_WINDOW_MS - now) / 1000));
    return { allowed: false, retryAfterSecs };
  }
  recent.push(now);
  attemptTimestampsByIp.set(ip, recent);
  if (attemptTimestampsByIp.size > 2000) {
    for (const [k, list] of attemptTimestampsByIp.entries()) {
      const pruned = list.filter((ts) => ts > cutoff);
      if (pruned.length === 0) attemptTimestampsByIp.delete(k);
    }
  }
  return { allowed: true, retryAfterSecs: 0 };
}

function matchesEnvInviteHash(candidateHash: string): boolean {
  const configured = process.env.INVITE_CODE_HASH?.trim();
  if (!configured) return false;

  const candidateBuf = Buffer.from(candidateHash, 'utf8');
  const hashes = configured
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter((h) => HEX_SHA256_RE.test(h));

  for (const expected of hashes) {
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (candidateBuf.length === expectedBuf.length && timingSafeEqual(candidateBuf, expectedBuf)) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether `inviteCodes/{sha256Hash}` exists in Firestore with `active: true`.
 * Rotatable directly in Firebase Console without redeploying the app.
 */
async function matchesFirestoreInviteDoc(candidateHash: string, projectId: string): Promise<boolean> {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/inviteCodes/${encodeURIComponent(candidateHash)}`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
  });
  if (res.status === 404 || res.status === 403) {
    return false;
  }
  if (!res.ok) {
    throw new Error(`Firestore invite check failed (${res.status})`);
  }
  const doc = (await res.json()) as {
    fields?: {
      active?: { booleanValue?: boolean };
    };
  };
  return doc.fields?.active?.booleanValue === true;
}

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

export async function handleVerifyInviteRequest(
  request: Request,
  options?: { now?: number; firebaseProjectId?: string },
): Promise<Response> {
  const now = options?.now ?? Date.now();
  const ip = getClientIp(request);
  const rate = checkInviteRateLimit(ip, now);
  if (!rate.allowed) {
    return jsonResponse(
      { valid: false, error: 'Too many attempts. Please wait before trying again.' },
      429,
      { 'Retry-After': String(rate.retryAfterSecs) },
    );
  }

  let code = '';
  try {
    const body = (await request.json()) as { code?: unknown };
    if (typeof body?.code === 'string') {
      code = body.code.trim();
    }
  } catch {
    return jsonResponse({ valid: false, error: 'Invalid request body' }, 400);
  }

  if (!code || code.length > 128) {
    return jsonResponse({ valid: false, error: 'Invite code is required.' }, 400);
  }

  const candidateHash = hashInviteCode(code);

  // 1. Check optional server-side env hash(es)
  if (matchesEnvInviteHash(candidateHash)) {
    return jsonResponse({ valid: true, codeHash: candidateHash }, 200);
  }

  // 2. Check rotatable Firestore hashed code doc `inviteCodes/{sha256}`
  const projectId = options?.firebaseProjectId ?? getFirebaseProjectId();
  if (!projectId) {
    return jsonResponse({ valid: false, error: 'Registration service not configured' }, 503);
  }

  try {
    const active = await matchesFirestoreInviteDoc(candidateHash, projectId);
    if (active) {
      return jsonResponse({ valid: true, codeHash: candidateHash }, 200);
    }
    return jsonResponse(
      { valid: false, error: 'Invalid invite code. Ask your group leader for the current code.' },
      403,
    );
  } catch (err) {
    console.error('Invite code verification failed:', err);
    return jsonResponse({ valid: false, error: 'Unable to verify invite code right now.' }, 502);
  }
}

export async function POST(request: Request): Promise<Response> {
  return handleVerifyInviteRequest(request);
}
