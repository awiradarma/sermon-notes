import { createPublicKey, verify as cryptoVerify, type JsonWebKey, type KeyObject } from 'node:crypto';

export const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

const DEFAULT_JWKS_TTL_MS = 60 * 60 * 1000; // 1 hour fallback
const CLOCK_SKEW_SECS = 60;

export interface VerifiedFirebaseUser {
  uid: string;
  email?: string;
  signInProvider?: string;
}

interface JwksCache {
  keys: Map<string, KeyObject>;
  expiresAt: number;
  fetchedAt: number;
}

let jwksCache: JwksCache | null = null;

export function resetFirebaseAuthCache(): void {
  jwksCache = null;
}

export function getFirebaseProjectId(): string | null {
  const id =
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    process.env.VITE_FIREBASE_PROJECT_ID?.trim();
  return id || null;
}

function parseMaxAgeMs(cacheControl: string | null): number {
  if (!cacheControl) return DEFAULT_JWKS_TTL_MS;
  const match = cacheControl.match(/max-age=(\d+)/i);
  if (!match) return DEFAULT_JWKS_TTL_MS;
  const secs = Number(match[1]);
  if (!Number.isFinite(secs) || secs <= 0) return DEFAULT_JWKS_TTL_MS;
  return secs * 1000;
}

async function fetchGoogleJwks(now: number): Promise<JwksCache> {
  const res = await fetch(FIREBASE_JWKS_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase JWKS (${res.status})`);
  }
  const data = (await res.json()) as { keys?: Array<JsonWebKey & { kid?: string }> };
  const keys = new Map<string, KeyObject>();
  for (const jwk of data.keys || []) {
    if (!jwk.kid) continue;
    try {
      keys.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
    } catch {
      // Ignore malformed JWK entries
    }
  }
  const ttlMs = parseMaxAgeMs(res.headers.get('cache-control'));
  const cache: JwksCache = {
    keys,
    expiresAt: now + ttlMs,
    fetchedAt: now,
  };
  jwksCache = cache;
  return cache;
}

async function getPublicKeyForKid(kid: string, now: number): Promise<KeyObject | null> {
  if (jwksCache && now < jwksCache.expiresAt) {
    const existing = jwksCache.keys.get(kid);
    if (existing) return existing;
    // If key wasn't found and cache is older than 60s, refresh once for key rotation
    if (now - jwksCache.fetchedAt < 60_000) {
      return null;
    }
  }

  const fresh = await fetchGoogleJwks(now);
  return fresh.keys.get(kid) ?? null;
}

function decodeBase64UrlJson<T>(segment: string): T | null {
  try {
    const raw = Buffer.from(segment, 'base64url').toString('utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function extractBearerToken(request: Request): string | null {
  const header = request.headers.get('authorization');
  if (!header) return null;
  const match = header.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : null;
}

/**
 * Verifies a Firebase Auth ID token (RS256 JWT) server-side against Google's
 * Secure Token Service JWKS. Rejects missing/invalid signatures, expired tokens,
 * mismatched project audience/issuer, and anonymous Firebase sessions.
 */
export async function verifyFirebaseIdToken(
  token: string,
  options?: { projectId?: string; now?: number },
): Promise<VerifiedFirebaseUser | null> {
  const projectId = options?.projectId ?? getFirebaseProjectId();
  if (!projectId) {
    throw new Error('FIREBASE_PROJECT_ID is not configured');
  }

  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return null;

  const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(headerB64);
  if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return null;
  }

  const payload = decodeBase64UrlJson<{
    exp?: number;
    iat?: number;
    auth_time?: number;
    aud?: string;
    iss?: string;
    sub?: string;
    email?: string;
    firebase?: { sign_in_provider?: string };
  }>(payloadB64);

  if (!payload) return null;

  const now = options?.now ?? Date.now();
  const nowSec = Math.floor(now / 1000);

  // Required Firebase ID token claim checks
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + CLOCK_SKEW_SECS) return null;
  if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + CLOCK_SKEW_SECS) {
    return null;
  }
  if (payload.aud !== projectId) return null;
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) return null;
  if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
    return null;
  }

  // No anonymous access
  if (payload.firebase?.sign_in_provider === 'anonymous') {
    return null;
  }

  const publicKey = await getPublicKeyForKid(header.kid, now);
  if (!publicKey) return null;

  try {
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
    const signature = Buffer.from(sigB64, 'base64url');
    const isValid = cryptoVerify('RSA-SHA256', signingInput, publicKey, signature);
    if (!isValid) return null;
  } catch {
    return null;
  }

  return {
    uid: payload.sub,
    ...(typeof payload.email === 'string' ? { email: payload.email } : {}),
    ...(typeof payload.firebase?.sign_in_provider === 'string'
      ? { signInProvider: payload.firebase.sign_in_provider }
      : {}),
  };
}
