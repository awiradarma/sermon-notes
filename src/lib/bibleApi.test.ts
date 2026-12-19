import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { fetchBibleText, fetchBiblePassage, clearBiblePassageCache } from './bibleApi'

const okResponse = (body: unknown) =>
  ({ ok: true, statusText: 'OK', json: async () => body }) as Response

describe('fetchBibleText', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('VITE_BIBLE_API_KEY', 'test-key')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('returns null and warns when the API key is missing', async () => {
    vi.stubEnv('VITE_BIBLE_API_KEY', '')
    expect(await fetchBibleText('John 3:16')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(console.warn).toHaveBeenCalled()
  })

  it('sends the api-key header and URL-encoded query', async () => {
    fetchMock.mockResolvedValue(okResponse({ data: {} }))
    await fetchBibleText('1 John 1:9; Romans 8:1')

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(
      `https://rest.api.bible/v1/bibles/9879dbb7cfe39e4d-01/search?query=${encodeURIComponent('1 John 1:9; Romans 8:1')}`,
    )
    expect(init.headers['api-key']).toBe('test-key')
  })

  it('defaults to the WEB translation', async () => {
    fetchMock.mockResolvedValue(okResponse({ data: {} }))
    await fetchBibleText('John 3:16')
    expect(fetchMock.mock.calls[0][0]).toContain('/bibles/9879dbb7cfe39e4d-01/')
  })

  it('uses the preferred translation saved in localStorage', async () => {
    localStorage.setItem('preferredBibleId', 'de4e12af7f28f599-01')
    fetchMock.mockResolvedValue(okResponse({ data: {} }))
    await fetchBibleText('John 3:16')
    expect(fetchMock.mock.calls[0][0]).toContain('/bibles/de4e12af7f28f599-01/')
  })

  it('returns the first passage content when passages are present', async () => {
    fetchMock.mockResolvedValue(
      okResponse({ data: { passages: [{ content: '<p>First</p>' }, { content: '<p>Second</p>' }] } }),
    )
    expect(await fetchBibleText('John 3:16')).toBe('<p>First</p>')
  })

  it('wraps joined verse text in a paragraph when only verses are present', async () => {
    fetchMock.mockResolvedValue(
      okResponse({ data: { verses: [{ text: 'In the beginning' }, { text: 'God created' }] } }),
    )
    expect(await fetchBibleText('Genesis 1:1')).toBe('<p>In the beginning God created</p>')
  })

  it('prefers passages over verses', async () => {
    fetchMock.mockResolvedValue(
      okResponse({ data: { passages: [{ content: '<p>P</p>' }], verses: [{ text: 'V' }] } }),
    )
    expect(await fetchBibleText('x')).toBe('<p>P</p>')
  })

  it('returns null when there are no results', async () => {
    fetchMock.mockResolvedValue(okResponse({ data: { passages: [], verses: [] } }))
    expect(await fetchBibleText('nothing')).toBeNull()
  })

  it('returns null when the response has no data', async () => {
    fetchMock.mockResolvedValue(okResponse({}))
    expect(await fetchBibleText('nothing')).toBeNull()
  })

  it('returns null and warns on a non-OK response', async () => {
    fetchMock.mockResolvedValue({ ok: false, statusText: 'Unauthorized' } as Response)
    expect(await fetchBibleText('John 3:16')).toBeNull()
    expect(console.warn).toHaveBeenCalledWith('api.bible error', 'Unauthorized')
  })

  it('returns null and logs when fetch rejects', async () => {
    fetchMock.mockRejectedValue(new Error('network down'))
    expect(await fetchBibleText('John 3:16')).toBeNull()
    expect(console.error).toHaveBeenCalled()
  })

  it('returns null when the body is not valid JSON', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => {
        throw new SyntaxError('bad json')
      },
    } as unknown as Response)
    expect(await fetchBibleText('John 3:16')).toBeNull()
  })
})

describe('fetchBiblePassage', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    clearBiblePassageCache()
    localStorage.clear()
    fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('VITE_BIBLE_API_KEY', 'test-key')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('fetches via /passages/{osis} and caches subsequent calls', async () => {
    fetchMock.mockResolvedValue(okResponse({ data: { content: '<p>In the beginning...</p>' } }))
    const reading = {
      book: 'Genesis',
      osis: 'GEN',
      chapterStart: 1,
      chapterEnd: 1,
      label: 'Genesis 1',
    }
    const first = await fetchBiblePassage(reading)
    const second = await fetchBiblePassage(reading)

    expect(first).toBe('<p>In the beginning...</p>')
    expect(second).toBe('<p>In the beginning...</p>')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][0]).toContain('/bibles/9879dbb7cfe39e4d-01/passages/GEN.1?')
  })

  it('falls back to /search when /passages fails', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false, statusText: 'Not Found' } as Response)
      .mockResolvedValueOnce(okResponse({ data: { passages: [{ content: '<p>Fallback</p>' }] } }))

    const result = await fetchBiblePassage({
      book: 'Luke',
      osis: 'LUK',
      chapterStart: 1,
      chapterEnd: 1,
      verseStart: 1,
      verseEnd: 38,
      label: 'Luke 1:1-38',
    })

    expect(result).toBe('<p>Fallback</p>')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0][0]).toContain('/passages/LUK.1.1-LUK.1.38?')
    expect(fetchMock.mock.calls[1][0]).toContain('/search?query=Luke%201%3A1-38')
  })
})
