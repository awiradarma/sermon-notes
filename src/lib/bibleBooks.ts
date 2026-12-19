export interface BibleBookMeta {
  name: string;
  shortName: string;
  osis: string;
  chapters: number;
  testament: 'OT' | 'NT';
}

export const BIBLE_BOOK_META: readonly BibleBookMeta[] = [
  // Old Testament (39 books, 929 chapters)
  { name: 'Genesis', shortName: 'Gen', osis: 'GEN', chapters: 50, testament: 'OT' },
  { name: 'Exodus', shortName: 'Exod', osis: 'EXO', chapters: 40, testament: 'OT' },
  { name: 'Leviticus', shortName: 'Lev', osis: 'LEV', chapters: 27, testament: 'OT' },
  { name: 'Numbers', shortName: 'Num', osis: 'NUM', chapters: 36, testament: 'OT' },
  { name: 'Deuteronomy', shortName: 'Deut', osis: 'DEU', chapters: 34, testament: 'OT' },
  { name: 'Joshua', shortName: 'Josh', osis: 'JOS', chapters: 24, testament: 'OT' },
  { name: 'Judges', shortName: 'Judg', osis: 'JDG', chapters: 21, testament: 'OT' },
  { name: 'Ruth', shortName: 'Ruth', osis: 'RUT', chapters: 4, testament: 'OT' },
  { name: '1 Samuel', shortName: '1 Sam', osis: '1SA', chapters: 31, testament: 'OT' },
  { name: '2 Samuel', shortName: '2 Sam', osis: '2SA', chapters: 24, testament: 'OT' },
  { name: '1 Kings', shortName: '1 Kgs', osis: '1KI', chapters: 22, testament: 'OT' },
  { name: '2 Kings', shortName: '2 Kgs', osis: '2KI', chapters: 25, testament: 'OT' },
  { name: '1 Chronicles', shortName: '1 Chr', osis: '1CH', chapters: 29, testament: 'OT' },
  { name: '2 Chronicles', shortName: '2 Chr', osis: '2CH', chapters: 36, testament: 'OT' },
  { name: 'Ezra', shortName: 'Ezra', osis: 'EZR', chapters: 10, testament: 'OT' },
  { name: 'Nehemiah', shortName: 'Neh', osis: 'NEH', chapters: 13, testament: 'OT' },
  { name: 'Esther', shortName: 'Esth', osis: 'EST', chapters: 10, testament: 'OT' },
  { name: 'Job', shortName: 'Job', osis: 'JOB', chapters: 42, testament: 'OT' },
  { name: 'Psalms', shortName: 'Ps', osis: 'PSA', chapters: 150, testament: 'OT' },
  { name: 'Proverbs', shortName: 'Prov', osis: 'PRO', chapters: 31, testament: 'OT' },
  { name: 'Ecclesiastes', shortName: 'Eccl', osis: 'ECC', chapters: 12, testament: 'OT' },
  { name: 'Song of Solomon', shortName: 'Song', osis: 'SNG', chapters: 8, testament: 'OT' },
  { name: 'Isaiah', shortName: 'Isa', osis: 'ISA', chapters: 66, testament: 'OT' },
  { name: 'Jeremiah', shortName: 'Jer', osis: 'JER', chapters: 52, testament: 'OT' },
  { name: 'Lamentations', shortName: 'Lam', osis: 'LAM', chapters: 5, testament: 'OT' },
  { name: 'Ezekiel', shortName: 'Ezek', osis: 'EZK', chapters: 48, testament: 'OT' },
  { name: 'Daniel', shortName: 'Dan', osis: 'DAN', chapters: 12, testament: 'OT' },
  { name: 'Hosea', shortName: 'Hos', osis: 'HOS', chapters: 14, testament: 'OT' },
  { name: 'Joel', shortName: 'Joel', osis: 'JOL', chapters: 3, testament: 'OT' },
  { name: 'Amos', shortName: 'Amos', osis: 'AMO', chapters: 9, testament: 'OT' },
  { name: 'Obadiah', shortName: 'Obad', osis: 'OBA', chapters: 1, testament: 'OT' },
  { name: 'Jonah', shortName: 'Jonah', osis: 'JON', chapters: 4, testament: 'OT' },
  { name: 'Micah', shortName: 'Mic', osis: 'MIC', chapters: 7, testament: 'OT' },
  { name: 'Nahum', shortName: 'Nah', osis: 'NAM', chapters: 3, testament: 'OT' },
  { name: 'Habakkuk', shortName: 'Hab', osis: 'HAB', chapters: 3, testament: 'OT' },
  { name: 'Zephaniah', shortName: 'Zeph', osis: 'ZEP', chapters: 3, testament: 'OT' },
  { name: 'Haggai', shortName: 'Hag', osis: 'HAG', chapters: 2, testament: 'OT' },
  { name: 'Zechariah', shortName: 'Zech', osis: 'ZEC', chapters: 14, testament: 'OT' },
  { name: 'Malachi', shortName: 'Mal', osis: 'MAL', chapters: 4, testament: 'OT' },
  // New Testament (27 books, 260 chapters)
  { name: 'Matthew', shortName: 'Matt', osis: 'MAT', chapters: 28, testament: 'NT' },
  { name: 'Mark', shortName: 'Mark', osis: 'MRK', chapters: 16, testament: 'NT' },
  { name: 'Luke', shortName: 'Luke', osis: 'LUK', chapters: 24, testament: 'NT' },
  { name: 'John', shortName: 'John', osis: 'JHN', chapters: 21, testament: 'NT' },
  { name: 'Acts', shortName: 'Acts', osis: 'ACT', chapters: 28, testament: 'NT' },
  { name: 'Romans', shortName: 'Rom', osis: 'ROM', chapters: 16, testament: 'NT' },
  { name: '1 Corinthians', shortName: '1 Cor', osis: '1CO', chapters: 16, testament: 'NT' },
  { name: '2 Corinthians', shortName: '2 Cor', osis: '2CO', chapters: 13, testament: 'NT' },
  { name: 'Galatians', shortName: 'Gal', osis: 'GAL', chapters: 6, testament: 'NT' },
  { name: 'Ephesians', shortName: 'Eph', osis: 'EPH', chapters: 6, testament: 'NT' },
  { name: 'Philippians', shortName: 'Phil', osis: 'PHP', chapters: 4, testament: 'NT' },
  { name: 'Colossians', shortName: 'Col', osis: 'COL', chapters: 4, testament: 'NT' },
  { name: '1 Thessalonians', shortName: '1 Thess', osis: '1TH', chapters: 5, testament: 'NT' },
  { name: '2 Thessalonians', shortName: '2 Thess', osis: '2TH', chapters: 3, testament: 'NT' },
  { name: '1 Timothy', shortName: '1 Tim', osis: '1TI', chapters: 6, testament: 'NT' },
  { name: '2 Timothy', shortName: '2 Tim', osis: '2TI', chapters: 4, testament: 'NT' },
  { name: 'Titus', shortName: 'Titus', osis: 'TIT', chapters: 3, testament: 'NT' },
  { name: 'Philemon', shortName: 'Phlm', osis: 'PHM', chapters: 1, testament: 'NT' },
  { name: 'Hebrews', shortName: 'Heb', osis: 'HEB', chapters: 13, testament: 'NT' },
  { name: 'James', shortName: 'Jas', osis: 'JAS', chapters: 5, testament: 'NT' },
  { name: '1 Peter', shortName: '1 Pet', osis: '1PE', chapters: 5, testament: 'NT' },
  { name: '2 Peter', shortName: '2 Pet', osis: '2PE', chapters: 3, testament: 'NT' },
  { name: '1 John', shortName: '1 John', osis: '1JN', chapters: 5, testament: 'NT' },
  { name: '2 John', shortName: '2 John', osis: '2JN', chapters: 1, testament: 'NT' },
  { name: '3 John', shortName: '3 John', osis: '3JN', chapters: 1, testament: 'NT' },
  { name: 'Jude', shortName: 'Jude', osis: 'JUD', chapters: 1, testament: 'NT' },
  { name: 'Revelation', shortName: 'Rev', osis: 'REV', chapters: 22, testament: 'NT' },
] as const;

export const BIBLE_BOOKS: string[] = BIBLE_BOOK_META.map((b) => b.name);

export const TOTAL_BIBLE_CHAPTERS = BIBLE_BOOK_META.reduce((sum, b) => sum + b.chapters, 0);

const BOOK_ALIASES: Record<string, string> = {
  psalm: 'Psalms',
  ps: 'Psalms',
  psa: 'Psalms',
  'song of songs': 'Song of Solomon',
  songs: 'Song of Solomon',
  canticles: 'Song of Solomon',
};

const BY_NAME = new Map<string, BibleBookMeta>();
const BY_OSIS = new Map<string, BibleBookMeta>();

for (const meta of BIBLE_BOOK_META) {
  BY_NAME.set(meta.name.toLowerCase(), meta);
  BY_NAME.set(meta.shortName.toLowerCase(), meta);
  BY_OSIS.set(meta.osis.toUpperCase(), meta);
}

for (const [alias, canonical] of Object.entries(BOOK_ALIASES)) {
  const meta = BY_NAME.get(canonical.toLowerCase());
  if (meta) BY_NAME.set(alias, meta);
}

export function getBookMeta(nameOrOsis: string): BibleBookMeta | undefined {
  const cleaned = nameOrOsis.trim().replace(/\.$/, '');
  if (!cleaned) return undefined;
  return BY_OSIS.get(cleaned.toUpperCase()) ?? BY_NAME.get(cleaned.toLowerCase());
}

/**
 * Extracts canonical book + chapter numbers from a human verse reference string.
 * Supports: "Genesis 1", "Genesis 9-10", "Luke 1:1-38", "Exodus 11:1-12:20",
 * "Philemon", "Philemon 1:4-7", "Psalm 1-2", "1 John 2:1-2".
 */
export function parseVerseChapters(ref: string): Array<{ book: string; osis: string; chapter: number }> {
  if (!ref || typeof ref !== 'string') return [];
  const trimmed = ref.trim().replace(/[–—]/g, '-');
  // Match leading book name (optional leading number + letters/spaces)
  const match = trimmed.match(/^((?:[1-3]\s+)?[A-Za-z][A-Za-z\s]*?)(?:\s+(\d.*))?$/);
  if (!match) return [];

  const bookRaw = match[1].trim();
  const rest = match[2]?.trim();
  const meta = getBookMeta(bookRaw);
  if (!meta) return [];

  // Single-chapter book with no chapter number (e.g. "Philemon", "Jude")
  if (!rest) {
    if (meta.chapters === 1) {
      return [{ book: meta.name, osis: meta.osis, chapter: 1 }];
    }
    return [];
  }

  // Cross-chapter verse range: "11:1-12:20"
  const crossChapter = rest.match(/^(\d+):\d+\s*-\s*(\d+):\d+$/);
  if (crossChapter) {
    const start = Math.max(1, Number(crossChapter[1]));
    const end = Math.min(meta.chapters, Number(crossChapter[2]));
    const out: Array<{ book: string; osis: string; chapter: number }> = [];
    for (let ch = start; ch <= end; ch++) {
      out.push({ book: meta.name, osis: meta.osis, chapter: ch });
    }
    return out;
  }

  // Chapter to chapter:verse range: "40-41:20"
  const chapterToChapterVerse = rest.match(/^(\d+)\s*-\s*(\d+):\d+$/);
  if (chapterToChapterVerse) {
    const start = Math.max(1, Number(chapterToChapterVerse[1]));
    const end = Math.min(meta.chapters, Number(chapterToChapterVerse[2]));
    const out: Array<{ book: string; osis: string; chapter: number }> = [];
    for (let ch = start; ch <= end; ch++) {
      out.push({ book: meta.name, osis: meta.osis, chapter: ch });
    }
    return out;
  }

  // Single chapter with verses: "1:1-38" or "3:16"
  const chapterVerse = rest.match(/^(\d+):\d+/);
  if (chapterVerse) {
    const ch = Number(chapterVerse[1]);
    if (ch >= 1 && ch <= meta.chapters) {
      return [{ book: meta.name, osis: meta.osis, chapter: ch }];
    }
    return [];
  }

  // Chapter range: "9-10"
  const chapterRange = rest.match(/^(\d+)\s*-\s*(\d+)$/);
  if (chapterRange) {
    const start = Math.max(1, Number(chapterRange[1]));
    const end = Math.min(meta.chapters, Number(chapterRange[2]));
    const out: Array<{ book: string; osis: string; chapter: number }> = [];
    for (let ch = start; ch <= end; ch++) {
      out.push({ book: meta.name, osis: meta.osis, chapter: ch });
    }
    return out;
  }

  // Single chapter: "1"
  const singleChapter = rest.match(/^(\d+)$/);
  if (singleChapter) {
    const ch = Number(singleChapter[1]);
    if (ch >= 1 && ch <= meta.chapters) {
      return [{ book: meta.name, osis: meta.osis, chapter: ch }];
    }
  }

  return [];
}
