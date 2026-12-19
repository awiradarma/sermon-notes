import {
  checkDriveRateLimit,
  extractAudioFileId,
  fetchDriveJson,
  findFileInFolder,
  getDriveConfig,
  ISO_DATE_RE,
  jsonResponse,
} from './_drive.js';

interface RawEnrichment {
  date?: string;
  day?: number;
  readings?: string[];
  podcast?: {
    title: string;
    audioFileId?: string;
    audioUrl?: string;
    durationSecs?: number;
  };
  sources?: Array<{ title: string; publisher: string; url: string }>;
  discussionQuestions?: string[];
}

export async function GET(request: Request): Promise<Response> {
  const limited = checkDriveRateLimit(request, 60);
  if (limited) return limited;

  const config = getDriveConfig();
  if (!config) {
    return jsonResponse({ error: 'Drive proxy not configured' }, 503);
  }

  const url = new URL(request.url);
  const segment = url.pathname.split('/').filter(Boolean).pop() || '';
  const date = segment.replace(/\.json$/, '');

  if (!ISO_DATE_RE.test(date)) {
    return jsonResponse({ error: 'Invalid date format (expected YYYY-MM-DD)' }, 400);
  }

  try {
    const file = await findFileInFolder(`${date}.json`, config);
    if (!file) {
      return jsonResponse({ error: 'No enrichment for this date' }, 404, 'public, s-maxage=30');
    }

    const raw = await fetchDriveJson<RawEnrichment>(file.id, config);
    const enrichment: RawEnrichment = { ...raw };

    if (raw.podcast) {
      const audioFileId = extractAudioFileId(raw.podcast);
      if (audioFileId) {
        enrichment.podcast = {
          title: raw.podcast.title,
          ...(raw.podcast.durationSecs != null ? { durationSecs: raw.podcast.durationSecs } : {}),
          audioFileId,
          audioUrl: `/api/plan-days/audio/${encodeURIComponent(audioFileId)}`,
        };
      }
    }

    return jsonResponse(enrichment, 200, 'public, s-maxage=60, stale-while-revalidate=300');
  } catch (err) {
    console.error(`Failed to proxy plan-day ${date}:`, err);
    return jsonResponse({ error: 'Failed to load day enrichment' }, 502);
  }
}
