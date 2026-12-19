import {
  checkDriveRateLimit,
  getDriveConfig,
  jsonResponse,
  validateAudioFileInFolder,
} from '../_drive.js';

async function fetchUpstreamAudio(
  fileId: string,
  apiKey: string,
  rangeHeader: string | null,
): Promise<Response> {
  const upstreamHeaders: Record<string, string> = {};
  if (rangeHeader) {
    upstreamHeaders.Range = rangeHeader;
  }

  // Primary: drive.usercontent.google.com avoids Drive API v3 unauthenticated
  // per-file media rate-limit 403s during rapid browser Range/scrubbing requests.
  const userContentUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;
  const primary = await fetch(userContentUrl, {
    headers: upstreamHeaders,
    redirect: 'follow',
  });
  const primaryType = primary.headers.get('content-type') || '';
  if ((primary.ok || primary.status === 206) && !primaryType.includes('text/html')) {
    return primary;
  }

  // Fallback: Drive API v3 alt=media
  const apiUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&key=${encodeURIComponent(apiKey)}`;
  return fetch(apiUrl, { headers: upstreamHeaders });
}

async function handleAudioRequest(request: Request, isHead: boolean): Promise<Response> {
  const limited = checkDriveRateLimit(request, 120);
  if (limited) return limited;

  const config = getDriveConfig();
  if (!config) {
    return jsonResponse({ error: 'Drive proxy not configured' }, 503);
  }

  const url = new URL(request.url);
  const fileId = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');

  // Strict security gate: folder-scoped files.list + YYYY-MM-DD-day-NNN.mp3 filename pattern
  const validation = await validateAudioFileInFolder(fileId, config);
  if (!validation.valid) {
    return jsonResponse({ error: validation.reason }, validation.status);
  }

  if (isHead) {
    const headers = new Headers({
      'Content-Type': 'audio/mpeg',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=86400',
    });
    if (validation.meta.size) {
      headers.set('Content-Length', validation.meta.size);
    }
    return new Response(null, { status: 200, headers });
  }

  const rangeHeader = request.headers.get('range');
  const upstream = await fetchUpstreamAudio(fileId, config.apiKey, rangeHeader);

  if (upstream.status === 416) {
    const headers = new Headers({
      'Accept-Ranges': 'bytes',
    });
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) headers.set('Content-Range', contentRange);
    return new Response(null, { status: 416, headers });
  }

  if (!upstream.ok && upstream.status !== 206) {
    return jsonResponse({ error: `Upstream audio fetch failed (${upstream.status})` }, 502);
  }

  const responseHeaders = new Headers({
    'Content-Type': 'audio/mpeg',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'public, max-age=86400',
  });

  const contentRange = upstream.headers.get('content-range');
  if (contentRange) responseHeaders.set('Content-Range', contentRange);

  const contentLength =
    upstream.headers.get('content-length') || (!rangeHeader ? validation.meta.size : null);
  if (contentLength) responseHeaders.set('Content-Length', contentLength);

  // Pass upstream ReadableStream directly without buffering into memory
  return new Response(upstream.body, {
    status: upstream.status === 206 ? 206 : 200,
    headers: responseHeaders,
  });
}

export async function GET(request: Request): Promise<Response> {
  return handleAudioRequest(request, false);
}

export async function HEAD(request: Request): Promise<Response> {
  return handleAudioRequest(request, true);
}
