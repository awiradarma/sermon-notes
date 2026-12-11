import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Note } from '../../lib/types'

const useAuthMock = vi.hoisted(() => vi.fn())
const useNotesMock = vi.hoisted(() => vi.fn())
const fetchUserProfileMock = vi.hoisted(() => vi.fn())
const fetchBibleTextMock = vi.hoisted(() => vi.fn())

vi.mock('../auth/AuthProvider', () => ({ useAuth: useAuthMock }))
vi.mock('../../lib/hooks', () => ({
  useNotes: useNotesMock,
  fetchUserProfile: fetchUserProfileMock,
}))
vi.mock('../../lib/bibleApi', () => ({ fetchBibleText: fetchBibleTextMock }))
vi.mock('./TipTapEditor', () => ({
  TipTapEditor: ({ content, onChange }: { content: string; onChange: (html: string) => void }) => (
    <textarea
      aria-label="Sermon Body"
      value={content}
      onChange={e => onChange(e.target.value)}
    />
  ),
}))

import { EditorView } from './EditorView'

const existingNote: Note = {
  docId: 'existing-1',
  userId: 'u1',
  title: 'Grace Alone',
  preacher: 'Pastor Bob',
  sermonDate: new Date(2026, 2, 10, 12, 0, 0),
  seriesTitle: 'Ephesians',
  verses: ['Ephesians 2:8'],
  tags: ['grace', 'ephesians'],
  content: '<p>By grace you have been saved</p>',
  scriptureContent: '<p>For by grace...</p>',
  bibleVersion: '06125adad2d5898a-01', // ASV
  isPublic: true,
  heartCount: 2,
  imageUrls: [],
  updatedAt: new Date(2026, 2, 10),
}

describe('EditorView', () => {
  let addNote: ReturnType<typeof vi.fn>
  let updateNote: ReturnType<typeof vi.fn>
  let removeNote: ReturnType<typeof vi.fn>
  let generateNoteId: ReturnType<typeof vi.fn>

  beforeEach(() => {
    addNote = vi.fn().mockResolvedValue({ id: 'gen-1' })
    updateNote = vi.fn().mockResolvedValue(undefined)
    removeNote = vi.fn().mockResolvedValue(undefined)
    generateNoteId = vi.fn().mockReturnValue('gen-1')

    useAuthMock.mockReturnValue({ user: { uid: 'u1', email: 'u@test.com' }, loading: false })
    useNotesMock.mockReturnValue({
      notes: [existingNote],
      loading: false,
      addNote,
      updateNote,
      removeNote,
      generateNoteId,
    })
    fetchUserProfileMock.mockResolvedValue({
      userId: 'u1',
      displayName: 'User',
      knownPreachers: ['Pastor Bob', 'Pastor Alice'],
      knownTags: ['grace', 'hope'],
      themePreference: 'auto',
    })
    fetchBibleTextMock.mockResolvedValue('<p>For God so loved the world</p>')
  })

  it('requires a non-empty title before saving', async () => {
    const user = userEvent.setup()
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})

    render(<EditorView />)
    await user.click(screen.getByRole('button', { name: /Save Notes/i }))

    expect(alertSpy).toHaveBeenCalledWith('Title is required')
    expect(addNote).not.toHaveBeenCalled()
  })

  it('creates a new note, auto-tags Bible books, adds/removes manual tags, and saves', async () => {
    const user = userEvent.setup()
    const onSaved = vi.fn()
    const onNoteCreated = vi.fn()

    render(<EditorView onSaved={onSaved} onNoteCreated={onNoteCreated} />)

    await user.type(screen.getByPlaceholderText('Sermon Title *'), 'God So Loved')
    await user.type(screen.getByPlaceholderText('Preacher'), 'Pastor John')
    await user.type(screen.getByPlaceholderText('Series'), 'Gospel of John')
    await user.type(screen.getByPlaceholderText(/Verses/i), 'John 3:16, 1 Corinthians 13:4')

    // Auto-tagged Bible books (lowercased, spaces stripped)
    expect(await screen.findByText('#john')).toBeInTheDocument()
    expect(screen.getByText('#1corinthians')).toBeInTheDocument()

    // Manual tag entry with leading # stripped and duplicates ignored
    const tagInput = screen.getByPlaceholderText('Add tag...')
    await user.type(tagInput, '#love{Enter}')
    expect(screen.getByText('#love')).toBeInTheDocument()
    await user.type(tagInput, 'love{Enter}')
    expect(screen.getAllByText('#love')).toHaveLength(1)

    // Remove manual tag
    const loveChip = screen.getByText('#love')
    await user.click(loveChip.querySelector('button')!)
    expect(screen.queryByText('#love')).not.toBeInTheDocument()

    // Toggle publish and edit content
    await user.click(screen.getByLabelText(/Publish to Public Feed/i))
    await user.type(screen.getByLabelText('Sermon Body'), '<p>Key takeaway</p>')

    await user.click(screen.getByRole('button', { name: /Save Notes/i }))

    await waitFor(() => expect(addNote).toHaveBeenCalledTimes(1))
    expect(onNoteCreated).toHaveBeenCalledWith('gen-1')
    expect(onSaved).toHaveBeenCalledTimes(1)

    const [payload, id] = addNote.mock.calls[0]
    expect(id).toBe('gen-1')
    expect(payload).toMatchObject({
      title: 'God So Loved',
      preacher: 'Pastor John',
      seriesTitle: 'Gospel of John',
      verses: ['John 3:16', '1 Corinthians 13:4'],
      tags: ['john', '1corinthians'],
      content: '<p>Key takeaway</p>',
      isPublic: true,
    })
  })

  it('alerts and logs when saving fails', async () => {
    addNote.mockRejectedValueOnce(new Error('network error'))
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const user = userEvent.setup()

    render(<EditorView />)
    await user.type(screen.getByPlaceholderText('Sermon Title *'), 'Failing Note')
    await user.click(screen.getByRole('button', { name: /Save Notes/i }))

    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('Failed to save'))
    expect(errSpy).toHaveBeenCalled()
  })

  it('loads an existing note with saved scripture (even when notes are ready on mount) without redundant auto-fetch', async () => {
    vi.useFakeTimers()
    render(<EditorView existingNoteId="existing-1" />)

    expect(screen.getByDisplayValue('Grace Alone')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Pastor Bob')).toBeInTheDocument()
    expect(screen.getByDisplayValue('2026-03-10')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Ephesians')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Ephesians 2:8')).toBeInTheDocument()
    expect(screen.getByText('Scripture Reference (ASV)')).toBeInTheDocument()
    expect(screen.getByText('For by grace...')).toBeInTheDocument()

    // Advancing past the 1s debounce should NOT auto-fetch since versesText === scriptureRefLoaded
    await act(async () => {
      vi.advanceTimersByTime(1500)
    })
    expect(fetchBibleTextMock).not.toHaveBeenCalled()
  })

  it('uses updateNote when saving an existing note so heartCount is preserved', async () => {
    const user = userEvent.setup()
    const onSaved = vi.fn()

    render(<EditorView existingNoteId="existing-1" onSaved={onSaved} />)
    const titleInput = screen.getByDisplayValue('Grace Alone')
    await user.clear(titleInput)
    await user.type(titleInput, 'Grace Alone Updated')
    await user.click(screen.getByRole('button', { name: /Save Notes/i }))

    await waitFor(() => expect(updateNote).toHaveBeenCalledTimes(1))
    expect(addNote).not.toHaveBeenCalled()
    expect(updateNote).toHaveBeenCalledWith(
      'existing-1',
      expect.objectContaining({ title: 'Grace Alone Updated' }),
    )
    expect(updateNote.mock.calls[0][1]).not.toHaveProperty('heartCount')
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('sanitizes XSS payloads in fetched scripture HTML', async () => {
    vi.useFakeTimers()
    fetchBibleTextMock.mockResolvedValueOnce('<p>Safe verse</p><script>window.__xss=1</script><img src=x onerror=alert(1) />')

    const { container } = render(<EditorView />)
    fireEvent.change(screen.getByPlaceholderText(/Verses/i), { target: { value: 'John 3:16' } })
    await act(async () => {
      vi.advanceTimersByTime(1000)
    })

    expect(screen.getByText('Safe verse')).toBeInTheDocument()
    expect(container.querySelector('script')).toBeNull()
    expect(container.innerHTML).not.toContain('onerror')
  })

  it('debounces scripture fetching when verses change and supports manual refresh & collapse', async () => {
    vi.useFakeTimers()
    localStorage.setItem('preferredBibleId', 'de4e12af7f28f599-01') // KJV

    render(<EditorView />)

    const versesInput = screen.getByPlaceholderText(/Verses/i)
    fireEvent.change(versesInput, { target: { value: 'John 3:16' } })

    expect(fetchBibleTextMock).not.toHaveBeenCalled()
    await act(async () => {
      vi.advanceTimersByTime(1000)
    })

    expect(fetchBibleTextMock).toHaveBeenCalledWith('John 3:16')
    expect(screen.getByText('For God so loved the world')).toBeInTheDocument()
    expect(screen.getByText('Scripture Reference (KJV)')).toBeInTheDocument()

    // Collapse and re-expand scripture box
    fireEvent.click(screen.getByRole('button', { name: /Scripture Reference \(KJV\)/i }))
    expect(screen.queryByText('For God so loved the world')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Scripture Reference \(KJV\)/i }))
    expect(screen.getByText('For God so loved the world')).toBeInTheDocument()

    // Manual fetch failure shows fallback message
    fetchBibleTextMock.mockResolvedValueOnce(null)
    await act(async () => {
      fireEvent.click(screen.getByTitle('Fetch Scripture'))
    })
    expect(screen.getByText(/Failed to load scripture/i)).toBeInTheDocument()
  })

  it('toggles sermon header details manually and collapses on scroll when unfocused', () => {
    const { container } = render(<EditorView />)
    const toggleBtn = screen.getByRole('button', { name: /Hide Sermon Details/i })

    fireEvent.click(toggleBtn)
    expect(screen.getByRole('button', { name: /Show Sermon Details/i })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Show Sermon Details/i }))
    expect(screen.getByRole('button', { name: /Hide Sermon Details/i })).toBeInTheDocument()

    // Scroll collapse
    const scroller = container.firstElementChild as HTMLDivElement
    Object.defineProperty(scroller, 'scrollTop', { value: 150, configurable: true })
    fireEvent.scroll(scroller)
    expect(screen.getByRole('button', { name: /Show Sermon Details/i })).toBeInTheDocument()
  })

  it('deletes an existing note when confirmed and ignores when cancelled', async () => {
    const user = userEvent.setup()
    const onSaved = vi.fn()
    const confirmSpy = vi.spyOn(window, 'confirm')

    render(<EditorView existingNoteId="existing-1" onSaved={onSaved} />)

    confirmSpy.mockReturnValueOnce(false)
    await user.click(screen.getByRole('button', { name: /Delete/i }))
    expect(removeNote).not.toHaveBeenCalled()

    confirmSpy.mockReturnValueOnce(true)
    await user.click(screen.getByRole('button', { name: /Delete/i }))
    expect(removeNote).toHaveBeenCalledWith('existing-1')
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('auto-saves dirty notes with a title on unmount, and skips when clean or untitled', async () => {
    const onNoteCreated = vi.fn()
    const { unmount } = render(<EditorView onNoteCreated={onNoteCreated} />)

    fireEvent.change(screen.getByPlaceholderText('Sermon Title *'), {
      target: { value: 'Auto Saved Draft' },
    })
    unmount()

    await waitFor(() => expect(addNote).toHaveBeenCalledTimes(1))
    expect(addNote.mock.calls[0][0]).toMatchObject({ title: 'Auto Saved Draft' })
    expect(onNoteCreated).toHaveBeenCalledWith('gen-1')

    // Clean unmount without title should not auto-save
    addNote.mockClear()
    const second = render(<EditorView />)
    second.unmount()
    expect(addNote).not.toHaveBeenCalled()
  })
})
