import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Note } from '../../lib/types'

const usePublicNotesMock = vi.hoisted(() => vi.fn())
const fetchBibleTextMock = vi.hoisted(() => vi.fn())

vi.mock('../../lib/hooks', () => ({ usePublicNotes: usePublicNotesMock }))
vi.mock('../../lib/bibleApi', () => ({ fetchBibleText: fetchBibleTextMock }))

import { CommunityFeed } from './CommunityFeed'

const makeNote = (over: Partial<Note> = {}): Note => ({
  docId: 'p1',
  userId: 'u1',
  title: 'Sermon on the Mount',
  preacher: 'Pastor Grace',
  sermonDate: new Date(2026, 2, 20),
  verses: ['Matthew 5:1'],
  tags: ['beatitudes', 'matthew'],
  seriesTitle: 'Kingdom Living',
  content: '<p>Blessed are the meek</p>',
  isPublic: true,
  heartCount: 3,
  imageUrls: [],
  updatedAt: new Date(2026, 2, 20),
  ...over,
})

describe('CommunityFeed', () => {
  let likeNote: ReturnType<typeof vi.fn>

  beforeEach(() => {
    likeNote = vi.fn().mockResolvedValue(undefined)
    fetchBibleTextMock.mockResolvedValue('<p>Seeing the multitudes...</p>')
    usePublicNotesMock.mockReturnValue({
      publicNotes: [
        makeNote(),
        makeNote({
          docId: 'p2',
          title: 'Prodigal Son',
          preacher: 'Pastor Mark',
          seriesTitle: '',
          sermonDate: new Date(2026, 1, 14),
          verses: [],
          tags: ['luke'],
          content: '<p>Mercy and return</p>',
          heartCount: 1,
        }),
      ],
      loading: false,
      likeNote,
    })
  })

  it('renders spinner while loading', () => {
    usePublicNotesMock.mockReturnValue({ publicNotes: [], loading: true, likeNote })
    const { container } = render(<CommunityFeed />)
    expect(container.querySelector('.animate-spin')).toBeInTheDocument()
  })

  it('renders empty state when no public notes exist', () => {
    usePublicNotesMock.mockReturnValue({ publicNotes: [], loading: false, likeNote })
    render(<CommunityFeed />)
    expect(screen.getByText('Quiet in the Sanctuary')).toBeInTheDocument()
  })

  it('filters and groups public notes and toggles group collapse', async () => {
    const user = userEvent.setup()
    render(<CommunityFeed />)

    expect(screen.getByText('2 public sermons')).toBeInTheDocument()
    const select = screen.getByRole('combobox')

    await user.selectOptions(select, 'series')
    expect(screen.getByRole('heading', { name: 'Kingdom Living' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Uncategorized' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Kingdom Living/i }))
    expect(screen.queryByText('Sermon on the Mount')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Kingdom Living/i }))
    expect(screen.getByText('Sermon on the Mount')).toBeInTheDocument()

    await user.selectOptions(select, 'preacher')
    expect(screen.getByRole('heading', { name: 'Pastor Grace' })).toBeInTheDocument()

    await user.type(screen.getByPlaceholderText(/Search notes/i), 'prodigal')
    expect(screen.getByText('1 public sermons')).toBeInTheDocument()
    expect(screen.getByText('Prodigal Son')).toBeInTheDocument()
  })

  it('likes a note once, updates displayed count, and disables double-liking', async () => {
    const user = userEvent.setup()
    render(<CommunityFeed />)

    const likeBtn = screen.getByRole('button', { name: '3' })
    await user.click(likeBtn)

    expect(likeNote).toHaveBeenCalledTimes(1)
    expect(likeNote).toHaveBeenCalledWith('p1')
    expect(screen.getByRole('button', { name: '4' })).toBeDisabled()
  })

  it('opens full note modal, fetches verses, collapses scripture, and closes on Escape or button', async () => {
    const user = userEvent.setup()
    render(<CommunityFeed />)

    await user.click(screen.getByText('Blessed are the meek'))

    await waitFor(() => {
      expect(fetchBibleTextMock).toHaveBeenCalledWith('Matthew 5:1')
      expect(screen.getByText('Seeing the multitudes...')).toBeInTheDocument()
    })

    // Collapse scripture reference section
    await user.click(screen.getByRole('button', { name: /Scripture Reference/i }))
    expect(screen.queryByText('Seeing the multitudes...')).not.toBeInTheDocument()

    // Close modal via Escape key
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByText(/Scripture Reference/i)).not.toBeInTheDocument()

    // Open a note without verses and close via X button
    fetchBibleTextMock.mockClear()
    await user.click(screen.getByText('Mercy and return'))
    expect(fetchBibleTextMock).not.toHaveBeenCalled()

    const modalHeader = screen.getAllByText('Prodigal Son').find(el => el.tagName === 'H3' && el.className.includes('line-clamp-1'))!
    const closeBtn = modalHeader.parentElement!.querySelector('button')!
    await user.click(closeBtn)
    expect(screen.queryAllByText('Prodigal Son')).toHaveLength(1)
  })

  it('sanitizes XSS payloads in public note content and fetched scripture HTML', async () => {
    const user = userEvent.setup()
    usePublicNotesMock.mockReturnValue({
      publicNotes: [
        makeNote({
          content: '<p>Safe text</p><script>window.__xss=1</script><img src="x" onerror="window.__xss=2" />',
        }),
      ],
      loading: false,
      likeNote,
    })
    fetchBibleTextMock.mockResolvedValue('<p>Scripture</p><script>window.__xss=3</script><iframe src="https://evil.test"></iframe>')

    const { container } = render(<CommunityFeed />)
    expect(container.querySelector('script')).toBeNull()
    expect(container.innerHTML).not.toContain('onerror')
    expect(screen.getByText('Safe text')).toBeInTheDocument()

    await user.click(screen.getByText('Safe text'))
    await waitFor(() => expect(screen.getByText('Scripture')).toBeInTheDocument())
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('iframe')).toBeNull()
    expect(container.innerHTML).not.toContain('onerror')
  })

  it('filters to Reading Plan reflections via the Reading Plan filter chip', async () => {
    const user = userEvent.setup()
    usePublicNotesMock.mockReturnValue({
      publicNotes: [
        makeNote({ docId: 'sermon-1', title: 'Regular Sunday Sermon' }),
        makeNote({
          docId: 'plan-1',
          title: 'Day 1 — Genesis 1 · Matthew 1',
          preacher: '',
          seriesTitle: 'Two-Year Reading Plan',
          tags: ['reading-plan', 'day-001'],
          planId: 'two-year-volume-1',
          planDay: 1,
        }),
      ],
      loading: false,
      likeNote,
    })

    render(<CommunityFeed />)
    expect(screen.getByText('Regular Sunday Sermon')).toBeInTheDocument()
    expect(screen.getByText('Day 1 — Genesis 1 · Matthew 1')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Reading Plan/i }))
    expect(screen.queryByText('Regular Sunday Sermon')).not.toBeInTheDocument()
    expect(screen.getByText('Day 1 — Genesis 1 · Matthew 1')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /All Notes/i }))
    expect(screen.getByText('Regular Sunday Sermon')).toBeInTheDocument()
  })
})
