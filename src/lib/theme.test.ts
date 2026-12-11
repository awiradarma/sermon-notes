import { describe, it, expect } from 'vitest'
import { getGroupTheme, THEME_CLASSES } from './theme'

describe('getGroupTheme', () => {
  it('is deterministic for the same input', () => {
    expect(getGroupTheme('March 2026')).toBe(getGroupTheme('March 2026'))
  })

  it('always returns one of the known theme classes', () => {
    for (const s of ['', 'a', 'Pastor Bob', 'Romans series', '日本語', 'x'.repeat(500)]) {
      expect(THEME_CLASSES).toContain(getGroupTheme(s))
    }
  })

  it('maps the empty string to the first theme (hash 0)', () => {
    expect(getGroupTheme('')).toBe(THEME_CLASSES[0])
  })

  it('spreads different inputs across more than one theme', () => {
    const used = new Set(
      Array.from({ length: 50 }, (_, i) => getGroupTheme(`group-${i}`)),
    )
    expect(used.size).toBeGreaterThan(1)
  })

  it('exposes light and dark variants for every theme class', () => {
    for (const c of THEME_CLASSES) {
      expect(c).toMatch(/dark:/)
    }
  })
})
