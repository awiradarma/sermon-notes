import { handleScriptureRequest } from './_scripture.js';

export async function GET(request: Request): Promise<Response> {
  return handleScriptureRequest(request);
}
