import type { SerializedNotePayload } from './draftStorage';

/**
 * Exact client-side mirror of `isValidNoteShape(data)` in `firestore.rules`.
 * Never weakens server rules; catches doomed writes before dispatching to Firestore
 * and applies ONLY lossless/safe repairs to the queued write payload (never truncates
 * note content, title, preacher, verses, or images).
 */
export const ALLOWED_NOTE_KEYS = new Set<string>([
  'userId',
  'authorName',
  'title',
  'preacher',
  'sermonDate',
  'verses',
  'tags',
  'seriesTitle',
  'content',
  'scriptureContent',
  'bibleVersion',
  'isPublic',
  'heartCount',
  'imageUrls',
  'updatedAt',
  'planId',
  'planDay',
]);

// Keys allowed in a client-queued SerializedNotePayload (excludes server-assigned userId/heartCount/updatedAt)
export const ALLOWED_SERIALIZED_PAYLOAD_KEYS = new Set<string>([
  'authorName',
  'title',
  'preacher',
  'sermonDate',
  'verses',
  'tags',
  'seriesTitle',
  'content',
  'scriptureContent',
  'bibleVersion',
  'isPublic',
  'imageUrls',
  'planId',
  'planDay',
]);

export const NOTE_SHAPE_LIMITS = {
  titleMin: 1,
  titleMax: 300,
  contentMax: 200_000,
  versesMax: 100,
  tagsMax: 30,
  preacherMax: 150,
  seriesTitleMax: 200,
  authorNameMax: 100,
  scriptureContentMax: 100_000,
  bibleVersionMax: 64,
  imageUrlsMax: 10,
  planIdMin: 1,
  planIdMax: 64,
  planDayMin: 1,
  planDayMax: 731,
} as const;

export interface PreflightViolation {
  field: string;
  rule: string;
  message: string;
}

export interface PreflightRepair {
  field: string;
  action: string;
}

export interface PreflightResult {
  valid: boolean;
  repairedPayload: SerializedNotePayload;
  violations: PreflightViolation[];
  repairs: PreflightRepair[];
}

export interface PayloadDiagnosticsMeta {
  fields: string[];
  titleLength?: number;
  contentLength?: number;
  versesCount?: number;
  tagsCount?: number;
  preacherLength?: number;
  seriesTitleLength?: number | null;
  authorNameLength?: number | null;
  scriptureContentLength?: number | null;
  bibleVersion?: string | null;
  imageUrlsCount?: number;
  isPublic?: boolean;
  hasPlanId?: boolean;
  planDay?: number | null;
  hasSermonDate?: boolean;
}

function isEsvVersion(version: unknown): boolean {
  return typeof version === 'string' && version.trim().toUpperCase() === 'ESV';
}

/**
 * Validates and safely repairs a queued note write payload against `firestore.rules` `isValidNoteShape`.
 *
 * Safe lossless repairs applied ONLY to the queued payload:
 * - Drop unknown keys not in `ALLOWED_SERIALIZED_PAYLOAD_KEYS`
 * - Strip ESV `scriptureContent` to `null`
 * - Dedupe & clamp `tags` to <= 30 (trimmed, non-empty strings)
 * - Dedupe exact duplicate `verses` (trimmed, non-empty strings; never truncates > 100 distinct verses)
 * - Coerce rules-disallowed nulls (`preacher: null -> ''`, `imageUrls: null -> []`)
 * - Coerce empty `planId: '' -> null` and empty `bibleVersion: '' -> null`
 * - Supply required default empty values on `operation === 'add'` (`content: ''`, `verses: []`, `tags: []`, `isPublic: false`, `imageUrls: []`)
 *
 * Lossy issues (empty/oversized title, oversized content, >100 verses, >150 preacher, etc.)
 * are NEVER truncated and instead returned as `violations` so the user can fix them with local draft intact.
 */
export function preflightAndRepairQueuedPayload(
  operation: 'add' | 'update',
  rawPayload: SerializedNotePayload & Record<string, unknown>,
): PreflightResult {
  const repairs: PreflightRepair[] = [];
  const violations: PreflightViolation[] = [];
  const cleaned: Record<string, unknown> = {};

  // 1. Copy only allowed keys; drop unknown keys
  const droppedKeys: string[] = [];
  for (const [key, value] of Object.entries(rawPayload)) {
    if (value === undefined) continue;
    if (!ALLOWED_SERIALIZED_PAYLOAD_KEYS.has(key)) {
      droppedKeys.push(key);
      continue;
    }
    cleaned[key] = value;
  }
  if (droppedKeys.length > 0) {
    repairs.push({
      field: droppedKeys.join(','),
      action: `Dropped unknown field(s): ${droppedKeys.join(', ')}`,
    });
  }

  // 2. On 'add', ensure required defaults exist so create matches isValidNoteShape
  if (operation === 'add') {
    if (cleaned.content === undefined) {
      cleaned.content = '';
      repairs.push({ field: 'content', action: 'Defaulted missing content to empty string' });
    }
    if (cleaned.isPublic === undefined) {
      cleaned.isPublic = false;
      repairs.push({ field: 'isPublic', action: 'Defaulted missing isPublic to false' });
    }
    if (cleaned.verses === undefined) {
      cleaned.verses = [];
      repairs.push({ field: 'verses', action: 'Defaulted missing verses to []' });
    }
    if (cleaned.tags === undefined) {
      cleaned.tags = [];
      repairs.push({ field: 'tags', action: 'Defaulted missing tags to []' });
    }
    if (cleaned.imageUrls === undefined) {
      cleaned.imageUrls = [];
      repairs.push({ field: 'imageUrls', action: 'Defaulted missing imageUrls to []' });
    }
  }

  // 3. Safe lossless coercions matching firestore.rules
  if ('preacher' in cleaned && cleaned.preacher === null) {
    cleaned.preacher = '';
    repairs.push({ field: 'preacher', action: 'Coerced null preacher to empty string' });
  }

  if ('imageUrls' in cleaned && cleaned.imageUrls === null) {
    cleaned.imageUrls = [];
    repairs.push({ field: 'imageUrls', action: 'Coerced null imageUrls to []' });
  }

  if ('planId' in cleaned && typeof cleaned.planId === 'string' && cleaned.planId.trim() === '') {
    cleaned.planId = null;
    repairs.push({ field: 'planId', action: 'Coerced empty planId to null' });
  }

  if (
    'bibleVersion' in cleaned &&
    typeof cleaned.bibleVersion === 'string' &&
    cleaned.bibleVersion.trim() === ''
  ) {
    cleaned.bibleVersion = null;
    repairs.push({ field: 'bibleVersion', action: 'Coerced empty bibleVersion to null' });
  }

  // Defense in depth: NEVER send ESV scripture text to Firestore
  if ('scriptureContent' in cleaned && cleaned.scriptureContent !== null && isEsvVersion(cleaned.bibleVersion)) {
    cleaned.scriptureContent = null;
    repairs.push({
      field: 'scriptureContent',
      action: 'Cleared ESV scriptureContent to null (ESV is never stored)',
    });
  }

  // Dedupe & clamp tags to <= 30 on queued payload only
  if ('tags' in cleaned && Array.isArray(cleaned.tags)) {
    const rawTags = cleaned.tags as unknown[];
    const seen = new Set<string>();
    const normalized: string[] = [];
    let modified = false;
    for (const item of rawTags) {
      if (typeof item !== 'string') {
        modified = true;
        continue;
      }
      const trimmed = item.trim();
      if (!trimmed || seen.has(trimmed)) {
        modified = true;
        continue;
      }
      seen.add(trimmed);
      normalized.push(trimmed);
      if (trimmed !== item) modified = true;
    }
    if (normalized.length > NOTE_SHAPE_LIMITS.tagsMax) {
      const originalCount = normalized.length;
      cleaned.tags = normalized.slice(0, NOTE_SHAPE_LIMITS.tagsMax);
      repairs.push({
        field: 'tags',
        action: `Deduped and clamped tags from ${originalCount} to ${NOTE_SHAPE_LIMITS.tagsMax}`,
      });
    } else if (modified) {
      cleaned.tags = normalized;
      repairs.push({
        field: 'tags',
        action: `Normalized/deduped tags (${rawTags.length} → ${normalized.length})`,
      });
    }
  }

  // Dedupe exact duplicate verses (never truncate distinct verses > 100)
  if ('verses' in cleaned && Array.isArray(cleaned.verses)) {
    const rawVerses = cleaned.verses as unknown[];
    const seen = new Set<string>();
    const deduped: string[] = [];
    let modified = false;
    for (const item of rawVerses) {
      if (typeof item !== 'string') {
        modified = true;
        continue;
      }
      const trimmed = item.trim();
      if (!trimmed || seen.has(trimmed)) {
        modified = true;
        continue;
      }
      seen.add(trimmed);
      deduped.push(trimmed);
      if (trimmed !== item) modified = true;
    }
    if (modified) {
      cleaned.verses = deduped;
      repairs.push({
        field: 'verses',
        action: `Normalized/deduped verses (${rawVerses.length} → ${deduped.length})`,
      });
    }
  }

  // 4. Validate every rule in firestore.rules isValidNoteShape
  if (operation === 'add' || 'title' in cleaned) {
    if (typeof cleaned.title !== 'string') {
      violations.push({
        field: 'title',
        rule: 'string (1..300)',
        message: 'Title is missing or invalid. Add a title before syncing.',
      });
    } else if (cleaned.title.length < NOTE_SHAPE_LIMITS.titleMin || cleaned.title.trim().length === 0) {
      violations.push({
        field: 'title',
        rule: 'size > 0',
        message: 'Title is empty. Add a title so this note can sync (your local draft is safe).',
      });
    } else if (cleaned.title.length > NOTE_SHAPE_LIMITS.titleMax) {
      violations.push({
        field: 'title',
        rule: `size <= ${NOTE_SHAPE_LIMITS.titleMax}`,
        message: `Title is ${cleaned.title.length} characters (max ${NOTE_SHAPE_LIMITS.titleMax}). Shorten the title to sync.`,
      });
    }
  }

  if (operation === 'add' || 'content' in cleaned) {
    if (typeof cleaned.content !== 'string') {
      violations.push({
        field: 'content',
        rule: 'string (<=200000)',
        message: 'Note body has an invalid type and cannot sync.',
      });
    } else if (cleaned.content.length > NOTE_SHAPE_LIMITS.contentMax) {
      violations.push({
        field: 'content',
        rule: `size <= ${NOTE_SHAPE_LIMITS.contentMax}`,
        message: `Note body is ${cleaned.content.length.toLocaleString()} characters (max ${NOTE_SHAPE_LIMITS.contentMax.toLocaleString()}). Split or shorten the note to sync — your local copy is untouched.`,
      });
    }
  }

  if (operation === 'add' || 'isPublic' in cleaned) {
    if (typeof cleaned.isPublic !== 'boolean') {
      violations.push({
        field: 'isPublic',
        rule: 'bool',
        message: 'Sharing setting (isPublic) must be a boolean.',
      });
    }
  }

  if (operation === 'add' || 'verses' in cleaned) {
    if (!Array.isArray(cleaned.verses)) {
      violations.push({
        field: 'verses',
        rule: `list (<= ${NOTE_SHAPE_LIMITS.versesMax})`,
        message: 'Verses must be a list.',
      });
    } else if (cleaned.verses.length > NOTE_SHAPE_LIMITS.versesMax) {
      violations.push({
        field: 'verses',
        rule: `size <= ${NOTE_SHAPE_LIMITS.versesMax}`,
        message: `Note has ${cleaned.verses.length} verse references (max ${NOTE_SHAPE_LIMITS.versesMax}). Remove extra references to sync.`,
      });
    }
  }

  if (operation === 'add' || 'tags' in cleaned) {
    if (!Array.isArray(cleaned.tags)) {
      violations.push({
        field: 'tags',
        rule: `list (<= ${NOTE_SHAPE_LIMITS.tagsMax})`,
        message: 'Tags must be a list.',
      });
    } else if (cleaned.tags.length > NOTE_SHAPE_LIMITS.tagsMax) {
      violations.push({
        field: 'tags',
        rule: `size <= ${NOTE_SHAPE_LIMITS.tagsMax}`,
        message: `Note has ${cleaned.tags.length} tags (max ${NOTE_SHAPE_LIMITS.tagsMax}).`,
      });
    }
  }

  if ('preacher' in cleaned) {
    if (typeof cleaned.preacher !== 'string') {
      violations.push({
        field: 'preacher',
        rule: `string (<= ${NOTE_SHAPE_LIMITS.preacherMax})`,
        message: 'Preacher must be text.',
      });
    } else if (cleaned.preacher.length > NOTE_SHAPE_LIMITS.preacherMax) {
      violations.push({
        field: 'preacher',
        rule: `size <= ${NOTE_SHAPE_LIMITS.preacherMax}`,
        message: `Preacher name is ${cleaned.preacher.length} characters (max ${NOTE_SHAPE_LIMITS.preacherMax}). Shorten it to sync.`,
      });
    }
  }

  if ('seriesTitle' in cleaned && cleaned.seriesTitle !== null) {
    if (typeof cleaned.seriesTitle !== 'string') {
      violations.push({
        field: 'seriesTitle',
        rule: `null | string (<= ${NOTE_SHAPE_LIMITS.seriesTitleMax})`,
        message: 'Series title must be text.',
      });
    } else if (cleaned.seriesTitle.length > NOTE_SHAPE_LIMITS.seriesTitleMax) {
      violations.push({
        field: 'seriesTitle',
        rule: `size <= ${NOTE_SHAPE_LIMITS.seriesTitleMax}`,
        message: `Series title is ${cleaned.seriesTitle.length} characters (max ${NOTE_SHAPE_LIMITS.seriesTitleMax}). Shorten it to sync.`,
      });
    }
  }

  if ('authorName' in cleaned && cleaned.authorName !== null) {
    if (typeof cleaned.authorName !== 'string') {
      violations.push({
        field: 'authorName',
        rule: `null | string (<= ${NOTE_SHAPE_LIMITS.authorNameMax})`,
        message: 'Author name must be text.',
      });
    } else if (cleaned.authorName.length > NOTE_SHAPE_LIMITS.authorNameMax) {
      violations.push({
        field: 'authorName',
        rule: `size <= ${NOTE_SHAPE_LIMITS.authorNameMax}`,
        message: `Author name is ${cleaned.authorName.length} characters (max ${NOTE_SHAPE_LIMITS.authorNameMax}). Update your display name in Settings.`,
      });
    }
  }

  if ('scriptureContent' in cleaned && cleaned.scriptureContent !== null) {
    if (typeof cleaned.scriptureContent !== 'string') {
      violations.push({
        field: 'scriptureContent',
        rule: `null | string (<= ${NOTE_SHAPE_LIMITS.scriptureContentMax})`,
        message: 'Scripture snapshot has an invalid type.',
      });
    } else if (cleaned.scriptureContent.length > NOTE_SHAPE_LIMITS.scriptureContentMax) {
      violations.push({
        field: 'scriptureContent',
        rule: `size <= ${NOTE_SHAPE_LIMITS.scriptureContentMax}`,
        message: `Stored scripture text is ${cleaned.scriptureContent.length.toLocaleString()} characters (max ${NOTE_SHAPE_LIMITS.scriptureContentMax.toLocaleString()}).`,
      });
    }
  }

  if ('bibleVersion' in cleaned && cleaned.bibleVersion !== null) {
    if (typeof cleaned.bibleVersion !== 'string') {
      violations.push({
        field: 'bibleVersion',
        rule: `null | string (<= ${NOTE_SHAPE_LIMITS.bibleVersionMax})`,
        message: 'Bible version must be text.',
      });
    } else if (cleaned.bibleVersion.length > NOTE_SHAPE_LIMITS.bibleVersionMax) {
      violations.push({
        field: 'bibleVersion',
        rule: `size <= ${NOTE_SHAPE_LIMITS.bibleVersionMax}`,
        message: `Bible version code is ${cleaned.bibleVersion.length} characters (max ${NOTE_SHAPE_LIMITS.bibleVersionMax}).`,
      });
    }
  }

  if ('imageUrls' in cleaned) {
    if (!Array.isArray(cleaned.imageUrls)) {
      violations.push({
        field: 'imageUrls',
        rule: `list (<= ${NOTE_SHAPE_LIMITS.imageUrlsMax})`,
        message: 'Image URLs must be a list.',
      });
    } else if (cleaned.imageUrls.length > NOTE_SHAPE_LIMITS.imageUrlsMax) {
      violations.push({
        field: 'imageUrls',
        rule: `size <= ${NOTE_SHAPE_LIMITS.imageUrlsMax}`,
        message: `Note has ${cleaned.imageUrls.length} images (max ${NOTE_SHAPE_LIMITS.imageUrlsMax}).`,
      });
    }
  }

  if ('planId' in cleaned && cleaned.planId !== null) {
    if (typeof cleaned.planId !== 'string') {
      violations.push({
        field: 'planId',
        rule: `null | string (1..${NOTE_SHAPE_LIMITS.planIdMax})`,
        message: 'Reading plan ID must be text.',
      });
    } else if (
      cleaned.planId.length < NOTE_SHAPE_LIMITS.planIdMin ||
      cleaned.planId.length > NOTE_SHAPE_LIMITS.planIdMax
    ) {
      violations.push({
        field: 'planId',
        rule: `size 1..${NOTE_SHAPE_LIMITS.planIdMax}`,
        message: `Reading plan ID length (${cleaned.planId.length}) must be 1–${NOTE_SHAPE_LIMITS.planIdMax} characters.`,
      });
    }
  }

  if ('planDay' in cleaned && cleaned.planDay !== null) {
    if (
      typeof cleaned.planDay !== 'number' ||
      !Number.isInteger(cleaned.planDay) ||
      cleaned.planDay < NOTE_SHAPE_LIMITS.planDayMin ||
      cleaned.planDay > NOTE_SHAPE_LIMITS.planDayMax
    ) {
      violations.push({
        field: 'planDay',
        rule: `null | int (${NOTE_SHAPE_LIMITS.planDayMin}..${NOTE_SHAPE_LIMITS.planDayMax})`,
        message: `Reading plan day must be an integer between ${NOTE_SHAPE_LIMITS.planDayMin} and ${NOTE_SHAPE_LIMITS.planDayMax}.`,
      });
    }
  }

  if ('sermonDate' in cleaned) {
    const parsed =
      typeof cleaned.sermonDate === 'string' || typeof cleaned.sermonDate === 'number'
        ? new Date(cleaned.sermonDate)
        : null;
    if (!parsed || Number.isNaN(parsed.getTime())) {
      violations.push({
        field: 'sermonDate',
        rule: 'valid timestamp',
        message: 'Sermon date is invalid. Pick a valid date to sync.',
      });
    }
  }

  return {
    valid: violations.length === 0,
    repairedPayload: cleaned as SerializedNotePayload,
    violations,
    repairs,
  };
}

/**
 * Produces strictly metadata-only diagnostics (field names + sizes/counts).
 * NEVER includes note content, scripture text, titles, preacher names, verses, or tags text.
 */
export function summarizePayloadForDiagnostics(
  payload: SerializedNotePayload & Record<string, unknown>,
): PayloadDiagnosticsMeta {
  const fields = Object.keys(payload).filter((k) => payload[k] !== undefined).sort();
  const meta: PayloadDiagnosticsMeta = { fields };

  if (typeof payload.title === 'string') meta.titleLength = payload.title.length;
  if (typeof payload.content === 'string') meta.contentLength = payload.content.length;
  if (Array.isArray(payload.verses)) meta.versesCount = payload.verses.length;
  if (Array.isArray(payload.tags)) meta.tagsCount = payload.tags.length;
  if (typeof payload.preacher === 'string') meta.preacherLength = payload.preacher.length;
  if (payload.seriesTitle === null) meta.seriesTitleLength = null;
  else if (typeof payload.seriesTitle === 'string') meta.seriesTitleLength = payload.seriesTitle.length;
  if (payload.authorName === null) meta.authorNameLength = null;
  else if (typeof payload.authorName === 'string') meta.authorNameLength = payload.authorName.length;
  if (payload.scriptureContent === null) meta.scriptureContentLength = null;
  else if (typeof payload.scriptureContent === 'string') {
    meta.scriptureContentLength = payload.scriptureContent.length;
  }
  if (payload.bibleVersion === null || typeof payload.bibleVersion === 'string') {
    meta.bibleVersion = payload.bibleVersion;
  }
  if (Array.isArray(payload.imageUrls)) meta.imageUrlsCount = payload.imageUrls.length;
  if (typeof payload.isPublic === 'boolean') meta.isPublic = payload.isPublic;
  if (payload.planId !== undefined) meta.hasPlanId = Boolean(payload.planId);
  if (payload.planDay !== undefined) meta.planDay = payload.planDay;
  if (payload.sermonDate !== undefined) meta.hasSermonDate = Boolean(payload.sermonDate);

  return meta;
}
