import {
  checkDriveRateLimit,
  fetchDriveJson,
  findFileInFolder,
  getDriveConfig,
  jsonResponse,
} from './_drive.js';

export async function GET(request?: Request): Promise<Response> {
  const limited = checkDriveRateLimit(request, 60);
  if (limited) return limited;

  const config = getDriveConfig();
  if (!config) {
    return jsonResponse({ error: 'Drive proxy not configured' }, 503);
  }

  try {
    const file = await findFileInFolder('index.json', config);
    if (!file) {
      return jsonResponse({ days: [] }, 404, 'public, s-maxage=30');
    }
    const manifest = await fetchDriveJson(file.id, config);
    return jsonResponse(manifest, 200, 'public, s-maxage=60, stale-while-revalidate=300');
  } catch (err) {
    console.error('Failed to proxy plan-days index:', err);
    return jsonResponse({ error: 'Failed to load plan manifest' }, 502);
  }
}
