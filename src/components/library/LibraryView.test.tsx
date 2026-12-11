import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Note } from '../../lib/types'

const useNotesMock = vi.hoisted(() => vi.fn())
vi.mock('../../lib/hooks', () => ({ useNotes: useNotesMock }))

import { LibraryView } from './LibraryView'

const makeNote = (over: Partial<Note> = {}): Note => ({
  docId: 'n1',
  userId: 'u1',
  title: 'Walking by Faith',
  preacher: 'Pastor Bob',
  sermonDate: new Date(2026, 2, 15), // March 2026
  verses: ['Hebrews 11:1', 'Romans 8:28'],
  tags: ['faith', 'hebrews'],
  seriesTitle: 'Faith Series',
  content: '<p>Notes here</p>',
  isPublic: false,
  heartCount: 0,
  imageUrls: [],
  updatedAt: new Date(2026, 2, 15),
  ...over,
})

describe('LibraryView', () => {
  let removeNote: ReturnType<typeof vi.fn>

  beforeEach(() => {
    removeNote = vi.fn().mockResolvedValue(undefined)
    useNotesMock.mockReturnValue({
      notes: [
        makeNote({ docId: 'n1', title: 'Walking by Faith', preacher: 'Pastor Bob', seriesTitle: 'Faith Series', sermonDate: new Date(2026, 2, 15), tags: ['faith'], isPublic: true }),
        makeNote({ docId: 'n2', title: 'Grace Abounds', preacher: 'Pastor Alice', seriesTitle: '', sermonDate: new Date(2026, 1, 10), tags: ['grace'] }),
      ],
      loading: false,
      removeNote,
    })
  })

  it('renders spinner while loading', () => {
    useNotesMock.mockReturnValue({ notes: [], loading: true, removeNote })
    const { container } = render(<LibraryView onEditNote={vi.fn()} />)
    expect(container.querySelector('.animate-spin')).toBeInTheDocument()
  })

  it('renders empty state when user has no notes', () => {
    useNotesMock.mockReturnValue({ notes: [], loading: false, removeNote })
    render(<LibraryView onEditNote={vi.fn()} />)
    expect(screen.getByText('No Notes Yet')).toBeInTheDocument()
  })

  it('lists notes grouped by month in reverse chronological order and opens note on click', async () => {
    const user = userEvent.setup()
    const onEditNote = vi.fn()
    render(<LibraryView onEditNote={onEditNote} />)

    expect(screen.getByText('2 sermons')).toBeInTheDocument()
    const headings = screen.getAllByRole('heading', { level: 3 }).map(h => h.textContent)
    // Group titles come before note titles inside each group
    expect(headings.indexOf('March 2026')).toBeLessThan(headings.indexOf('February 2026'))

    await user.click(screen.getByText('Walking by Faith'))
    expect(onEditNote).toHaveBeenCalledWith('n1')
  })

  it('filters notes by title, preacher, tag, and seriesTitle', async () => {
    const user = userEvent.setup()
    render(<LibraryView onEditNote={vi.fn()} />)
    const search = screen.getByPlaceholderText(/Search notes/i)

    await user.type(search, 'alice')
    expect(screen.getByText('1 sermons')).toBeInTheDocument()
    expect(screen.getByText('Grace Abounds')).toBeInTheDocument()
    expect(screen.queryByText('Walking by Faith')).not.toBeInTheDocument()

    await user.clear(search)
    await user.type(search, 'Faith Series')
    expect(screen.getByText('Walking by Faith')).toBeInTheDocument()
    expect(screen.queryByText('Grace Abounds')).not.toBeInTheDocument()

    await user.clear(search)
    await user.type(search, 'grace')
    expect(screen.getByText('Grace Abounds')).toBeInTheDocument()
  })

  it('switches grouping between month, series, and preacher and collapses groups', async () => {
    const user = userEvent.setup()
    render(<LibraryView onEditNote={vi.fn()} />)
    const select = screen.getByRole('combobox')

    await user.selectOptions(select, 'series')
    expect(screen.getByRole('heading', { name: 'Faith Series' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Uncategorized' })).toBeInTheDocument()

    // Collapse Faith Series group
    await user.click(screen.getByRole('button', { name: /Faith Series/i }))
    expect(screen.queryByText('Walking by Faith')).not.toBeInTheDocument()
    // Re-expand
    await user.click(screen.getByRole('button', { name: /Faith Series/i }))
    expect(screen.getByText('Walking by Faith')).toBeInTheDocument()

    await user.selectOptions(select, 'preacher')
    expect(screen.getByRole('heading', { name: 'Pastor Alice' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Pastor Bob' })).toBeInTheDocument()
  })

  it('supports selection mode, select all / deselect all, and confirmed bulk delete', async () => {
    const user = userEvent.setup()
    const onEditNote = vi.fn()
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {})

    render(<LibraryView onEditNote={onEditNote} />)

    await user.click(screen.getByRole('button', { name: 'Select' }))
    expect(screen.getByText('0 selected')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Delete Selected/i })).toBeDisabled()

    // Clicking a card in selection mode selects instead of opening editor
    await user.click(screen.getByText('Walking by Faith'))
    expect(onEditNote).not.toHaveBeenCalled()
    expect(screen.getByText('1 selected')).toBeInTheDocument()

    // Toggle select all -> deselect all -> select all
    await user.click(screen.getByRole('button', { name: /Select All/i }))
    expect(screen.getByText('2 selected')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Deselect All/i }))
    expect(screen.getByText('0 selected')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Select All/i }))
    await user.click(screen.getByRole('button', { name: /Delete Selected/i }))

    expect(confirmSpy).toHaveBeenCalledWith('Are you sure you want to delete 2 sermon notes?')
    expect(removeNote).toHaveBeenCalledTimes(2)
    expect(removeNote).toHaveBeenCalledWith('n1')
    expect(removeNote).toHaveBeenCalledWith('n2')
    expect(alertSpy).toHaveBeenCalledWith('Deletion complete!')
  })

  it('does not delete when bulk delete confirmation is cancelled', async () => {
    const user = userEvent.setup()
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<LibraryView onEditNote={vi.fn()} />)

    await user.click(screen.getByRole('button', { name: 'Select' }))
    await user.click(screen.getByRole('button', { name: /Select All/i }))
    await user.click(screen.getByRole('button', { name: /Delete Selected/i }))

    expect(removeNote).not.toHaveBeenCalled()
  })
})
