import {
  getDriveConfig,
  jsonResponse,
  validateAudioFileInFolder,
} from '../_drive.js';

async function handleAudioRequest(request: Request, isHead: boolean): Promise<Response> {
  const config = getDriveConfig();
  if (!config) {
    return jsonResponse({ error: 'Drive proxy not configured' }, 503);
  }

  const url = new URL(request.url);
  const fileId = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');

  // Strict security gate: parent folder check + YYYY-MM-DD-day-NNN.mp3 filename pattern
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

  const mediaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&key=${encodeURIComponent(config.apiKey)}`;
  const upstreamHeaders: Record<string, string> = {};
  const rangeHeader = request.headers.get('range');
  if (rangeHeader) {
    upstreamHeaders.Range = rangeHeader;
  }

  const upstream = await fetch(mediaUrl, { headers: upstreamHeaders });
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

  const contentLength = upstream.headers.get('content-length') || (!rangeHeader ? validation.meta.size : null);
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
