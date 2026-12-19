export const DEFAULT_DAILY_DEVOTION_FOLDER_ID = '15gUIp1rkDvgX-cc-9PeShYkaN6bBKIon';

export const DRIVE_FILE_ID_RE = /^[A-Za-z0-9_-]{10,128}$/;
export const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const AUDIO_FILENAME_RE = /^\d{4}-\d{2}-\d{2}-day-\d{3}\.mp3$/;

export interface DriveConfig {
  apiKey: string;
  folderId: string;
}

export interface DriveFileMeta {
  id: string;
  name: string;
  parents?: string[];
  mimeType?: string;
  size?: string;
  trashed?: boolean;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const FILE_LOOKUP_CACHE_MS = 60_000;
const DRIVE_RATE_WINDOW_MS = 60_000;
const lookupCache = new Map<string, CacheEntry<DriveFileMeta | null>>();
const audioListCache = new Map<string, CacheEntry<Map<string, DriveFileMeta>>>();
const driveIpTimestamps = new Map<string, number[]>();

export function clearDriveCache() {
  lookupCache.clear();
  audioListCache.clear();
  driveIpTimestamps.clear();
}

export function checkDriveRateLimit(
  request: Request | undefined,
  maxPerMin = 60,
  now: number = Date.now(),
): Response | null {
  if (!request) return null;
  const xff = request.headers.get('x-forwarded-for');
  const ip =
    (xff ? xff.split(',')[0]?.trim() : '') ||
    request.headers.get('x-real-ip')?.trim() ||
    'unknown';
  const cutoff = now - DRIVE_RATE_WINDOW_MS;
  const recent = (driveIpTimestamps.get(ip) || []).filter((ts) => ts > cutoff);
  if (recent.length >= maxPerMin) {
    driveIpTimestamps.set(ip, recent);
    const oldest = recent[0] ?? now;
    const retryAfter = Math.max(1, Math.ceil((oldest + DRIVE_RATE_WINDOW_MS - now) / 1000));
    return new Response(
      JSON.stringify({ error: 'Too many requests. Please wait a moment and try again.' }),
      {
        status: 429,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          'Retry-After': String(retryAfter),
        },
      },
    );
  }
  recent.push(now);
  driveIpTimestamps.set(ip, recent);
  if (driveIpTimestamps.size > 2000) {
    for (const [k, list] of driveIpTimestamps.entries()) {
      const pruned = list.filter((ts) => ts > cutoff);
      if (pruned.length === 0) driveIpTimestamps.delete(k);
    }
  }
  return null;
}

export function getDriveConfig(): DriveConfig | null {
  const apiKey = process.env.GOOGLE_DRIVE_API_KEY?.trim();
  if (!apiKey) return null;
  const folderId =
    process.env.DAILY_DEVOTION_FOLDER_ID?.trim() || DEFAULT_DAILY_DEVOTION_FOLDER_ID;
  return { apiKey, folderId };
}

export function jsonResponse(
  body: unknown,
  status = 200,
  cacheControl = 'no-store',
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
    },
  });
}

/**
 * Finds an exact filename directly inside the configured DailyDevotion folder.
 */
export async function findFileInFolder(
  fileName: string,
  config: DriveConfig,
): Promise<DriveFileMeta | null> {
  const cacheKey = `${config.folderId}:${fileName}`;
  const cached = lookupCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  // Only allow safe static filenames (already validated by callers)
  const safeName = fileName.replace(/'/g, '');
  const q = `'${config.folderId}' in parents and name = '${safeName}' and trashed = false`;
  const params = new URLSearchParams({
    q,
    fields: 'files(id,name,mimeType,size,parents)',
    pageSize: '1',
    key: config.apiKey,
  });

  const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`);
  if (!res.ok) {
    throw new Error(`Drive list failed (${res.status})`);
  }
  const data = (await res.json()) as { files?: DriveFileMeta[] };
  const file = data.files?.[0] ?? null;

  lookupCache.set(cacheKey, {
    value: file,
    expiresAt: Date.now() + FILE_LOOKUP_CACHE_MS,
  });

  return file;
}

/**
 * Fetches and parses JSON content for a validated Drive file ID.
 */
export async function fetchDriveJson<T = unknown>(
  fileId: string,
  config: DriveConfig,
): Promise<T> {
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&key=${encodeURIComponent(config.apiKey)}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Drive media fetch failed (${res.status})`);
  }
  return (await res.json()) as T;
}

/**
 * Lists all non-trashed .mp3 files directly inside the DailyDevotion folder.
 * Google Drive evaluates `'folderId' in parents` server-side on `files.list`
 * even for unauthenticated API-key requests (unlike `files.get`, which redacts
 * `parents`). Cached for 60 seconds in memory.
 */
async function listFolderAudioFiles(config: DriveConfig): Promise<Map<string, DriveFileMeta>> {
  const cached = audioListCache.get(config.folderId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const byId = new Map<string, DriveFileMeta>();
  const q = `'${config.folderId}' in parents and trashed = false and name contains '.mp3'`;
  let pageToken: string | undefined;

  do {
    const params = new URLSearchParams({
      q,
      fields: 'nextPageToken,files(id,name,mimeType,size)',
      pageSize: '1000',
      key: config.apiKey,
    });
    if (pageToken) {
      params.set('pageToken', pageToken);
    }

    const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`);
    if (!res.ok) {
      throw new Error(`Drive audio list failed (${res.status})`);
    }
    const data = (await res.json()) as { files?: DriveFileMeta[]; nextPageToken?: string };
    for (const file of data.files || []) {
      if (file.id) {
        byId.set(file.id, file);
      }
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  audioListCache.set(config.folderId, {
    value: byId,
    expiresAt: Date.now() + FILE_LOOKUP_CACHE_MS,
  });

  return byId;
}

/**
 * Validates that a Drive file ID is:
 *  1. Well-formed Drive ID
 *  2. Directly inside the DailyDevotion folder (server-side parent filter via `files.list`)
 *  3. Named YYYY-MM-DD-day-NNN.mp3
 *
 * Prevents open-proxy abuse of arbitrary public Drive file IDs.
 */
export async function validateAudioFileInFolder(
  fileId: string,
  config: DriveConfig,
): Promise<{ valid: true; meta: DriveFileMeta } | { valid: false; status: number; reason: string }> {
  if (!DRIVE_FILE_ID_RE.test(fileId)) {
    return { valid: false, status: 400, reason: 'Invalid file ID format' };
  }

  let folderFiles: Map<string, DriveFileMeta>;
  try {
    folderFiles = await listFolderAudioFiles(config);
  } catch (err) {
    console.error('Drive audio listing error:', err);
    return { valid: false, status: 502, reason: 'Drive folder listing error' };
  }

  const meta = folderFiles.get(fileId);
  if (!meta) {
    return { valid: false, status: 403, reason: 'File is not inside the DailyDevotion folder' };
  }
  if (typeof meta.name !== 'string' || !AUDIO_FILENAME_RE.test(meta.name)) {
    return { valid: false, status: 403, reason: 'File name does not match daily episode pattern' };
  }

  return { valid: true, meta };
}

export function extractAudioFileId(podcast?: {
  audioFileId?: string;
  audioUrl?: string;
}): string | null {
  if (podcast?.audioFileId && DRIVE_FILE_ID_RE.test(podcast.audioFileId)) {
    return podcast.audioFileId;
  }
  if (podcast?.audioUrl) {
    try {
      const parsed = new URL(podcast.audioUrl);
      const idParam = parsed.searchParams.get('id');
      if (idParam && DRIVE_FILE_ID_RE.test(idParam)) {
        return idParam;
      }
      const pathMatch = parsed.pathname.match(/\/file\/d\/([A-Za-z0-9_-]{10,128})/);
      if (pathMatch) {
        return pathMatch[1];
      }
    } catch {
      return null;
    }
  }
  return null;
}
