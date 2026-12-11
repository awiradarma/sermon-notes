import { describe, it, expect } from 'vitest'
import { BIBLE_BOOKS } from './bibleBooks'

describe('BIBLE_BOOKS', () => {
  it('contains all 66 books', () => {
    expect(BIBLE_BOOKS).toHaveLength(66)
  })

  it('has no duplicates', () => {
    expect(new Set(BIBLE_BOOKS).size).toBe(BIBLE_BOOKS.length)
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
})
