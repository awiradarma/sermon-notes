import { describe, it, expect } from 'vitest'
import { BIBLE_BOOKS, BIBLE_BOOK_META, TOTAL_BIBLE_CHAPTERS, getBookMeta, parseVerseChapters } from './bibleBooks'

describe('BIBLE_BOOKS', () => {
  it('contains all 66 books', () => {
    expect(BIBLE_BOOKS).toHaveLength(66)
    expect(BIBLE_BOOK_META).toHaveLength(66)
    expect(TOTAL_BIBLE_CHAPTERS).toBe(1189)
  })

  it('has no duplicates', () => {
    expect(new Set(BIBLE_BOOKS).size).toBe(BIBLE_BOOKS.length)
    expect(new Set(BIBLE_BOOK_META.map((b) => b.osis)).size).toBe(66)
  })

  it('is in canonical order from Genesis to Revelation', () => {
    expect(BIBLE_BOOKS[0]).toBe('Genesis')
    expect(BIBLE_BOOKS[BIBLE_BOOKS.length - 1]).toBe('Revelation')
    expect(BIBLE_BOOKS.indexOf('Malachi')).toBe(38) // last OT book
    expect(BIBLE_BOOKS.indexOf('Matthew')).toBe(39) // first NT book
  })

  it('includes numbered and multi-word books', () => {
    expect(BIBLE_BOOKS).toEqual(
      expect.arrayContaining(['1 Samuel', '2 Kings', 'Song of Solomon', '3 John']),
    )
  })

  it('has no blank or untrimmed entries', () => {
    for (const b of BIBLE_BOOKS) {
      expect(b.trim()).toBe(b)
      expect(b.length).toBeGreaterThan(0)
    }
  })

  it('resolves books by name, alias, and OSIS code', () => {
    expect(getBookMeta('Psalm')?.name).toBe('Psalms')
    expect(getBookMeta('PSA')?.name).toBe('Psalms')
    expect(getBookMeta('2CH')?.name).toBe('2 Chronicles')
    expect(getBookMeta('Unknown')).toBeUndefined()
  })

  it('parses single chapters, ranges, partial chapters, cross-chapter ranges, and single-chapter books', () => {
    expect(parseVerseChapters('Genesis 1')).toEqual([{ book: 'Genesis', osis: 'GEN', chapter: 1 }])
    expect(parseVerseChapters('Genesis 9-10')).toHaveLength(2)
    expect(parseVerseChapters('Luke 1:1-38')).toEqual([{ book: 'Luke', osis: 'LUK', chapter: 1 }])
    expect(parseVerseChapters('Exodus 11:1-12:20')).toEqual([
      { book: 'Exodus', osis: 'EXO', chapter: 11 },
      { book: 'Exodus', osis: 'EXO', chapter: 12 },
    ])
    expect(parseVerseChapters('Philemon')).toEqual([{ book: 'Philemon', osis: 'PHM', chapter: 1 }])
    expect(parseVerseChapters('Psalm 1-2')).toHaveLength(2)
  })
})
