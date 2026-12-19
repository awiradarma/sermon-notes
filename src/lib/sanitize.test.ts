import { describe, it, expect } from 'vitest'
import { sanitizeHtml, toSafeHttpsUrl } from './sanitize'

describe('sanitizeHtml', () => {
  it('returns empty string for null, undefined, or empty input', () => {
    expect(sanitizeHtml(null)).toBe('')
    expect(sanitizeHtml(undefined)).toBe('')
    expect(sanitizeHtml('')).toBe('')
  })

  it('preserves safe TipTap and scripture HTML', () => {
    const safe =
      '<h1>Title</h1><p><strong>Bold</strong> and <em>italic</em> <span class="v">16</span></p><ul><li>Item</li></ul><blockquote>Quote</blockquote>'
    expect(sanitizeHtml(safe)).toBe(safe)
  })

  it('strips script tags and inline event handlers', () => {
    const xss = '<p>Hello</p><script>alert("xss")</script><img src="x" onerror="alert(1)" />'
    const clean = sanitizeHtml(xss)
    expect(clean).not.toContain('<script')
    expect(clean).not.toContain('onerror')
    expect(clean).not.toContain('alert(')
    expect(clean).toContain('<p>Hello</p>')
  })

  it('strips javascript: URLs and dangerous embedded tags', () => {
    const payload =
      '<a href="javascript:alert(1)">click</a><iframe src="https://evil.test"></iframe><style>body{display:none}</style><svg onload="alert(1)"></svg>'
    const clean = sanitizeHtml(payload)
    expect(clean).not.toContain('javascript:')
    expect(clean).not.toContain('<iframe')
    expect(clean).not.toContain('<style')
    expect(clean).not.toContain('<svg')
    expect(clean).not.toContain('onload')
  })
})

describe('toSafeHttpsUrl', () => {
  it('accepts strict https URLs and rejects http, javascript, data, and malformed strings', () => {
    expect(toSafeHttpsUrl('https://www.esv.org')).toBe('https://www.esv.org/')
    expect(toSafeHttpsUrl('https://www.ligonier.org/learn/articles/genesis')).toBe(
      'https://www.ligonier.org/learn/articles/genesis',
    )
    expect(toSafeHttpsUrl('http://insecure.example.com')).toBeNull()
    expect(toSafeHttpsUrl('javascript:alert(1)')).toBeNull()
    expect(toSafeHttpsUrl('data:text/html,<script>alert(1)</script>')).toBeNull()
    expect(toSafeHttpsUrl('not a url')).toBeNull()
    expect(toSafeHttpsUrl(null)).toBeNull()
  })
})
