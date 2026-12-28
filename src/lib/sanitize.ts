import DOMPurify from 'dompurify';

const SANITIZE_CONFIG = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: [
    'style',
    'iframe',
    'object',
    'embed',
    'form',
    'input',
    'button',
    'textarea',
    'select',
  ],
  ALLOWED_URI_REGEXP: /^(?:https:|mailto:|#)/i,
};

export function sanitizeHtml(dirty: string | null | undefined): string {
  if (!dirty) return '';
  return DOMPurify.sanitize(dirty, SANITIZE_CONFIG);
}

// Small bounded in-memory LRU cache ONLY for user note body HTML (NEVER scripture/ESV text),
// cleared on sign-out so reopening or re-rendering a large (30 KB) note avoids repeated DOMPurify runs.
const NOTE_BODY_SANITIZE_CACHE_MAX = 16;
const noteBodySanitizeCache = new Map<string, string>();

export function sanitizeNoteBodyHtml(dirty: string | null | undefined): string {
  if (!dirty) return '';
  const cached = noteBodySanitizeCache.get(dirty);
  if (cached !== undefined) {
    // Refresh LRU order
    noteBodySanitizeCache.delete(dirty);
    noteBodySanitizeCache.set(dirty, cached);
    return cached;
  }
  const clean = DOMPurify.sanitize(dirty, SANITIZE_CONFIG);
  noteBodySanitizeCache.set(dirty, clean);
  if (noteBodySanitizeCache.size > NOTE_BODY_SANITIZE_CACHE_MAX) {
    const oldestKey = noteBodySanitizeCache.keys().next().value;
    if (oldestKey !== undefined) {
      noteBodySanitizeCache.delete(oldestKey);
    }
  }
  return clean;
}

export function clearNoteBodySanitizeCache(): void {
  noteBodySanitizeCache.clear();
}

/**
 * Validates that an external URL uses strict `https:` protocol.
 * Returns normalized href string or null for non-HTTPS / malformed URLs.
 */
export function toSafeHttpsUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}
