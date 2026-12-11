import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { Note } from '../../lib/types'

const useNotesMock = vi.hoisted(() => vi.fn())
vi.mock('../../lib/hooks', () => ({ useNotes: useNotesMock }))

import { InsightsView } from './InsightsView'

const WEEK_MS = 1000 * 60 * 60 * 24 * 7

const makeNote = (over: Partial<Note> = {}): Note => ({
  docId: 'n1',
  userId: 'u1',
  title: 'Note',
  preacher: 'Pastor Bob',
  sermonDate: new Date(2026, 2, 15),
  verses: [],
  tags: [],
  content: 'one two three',
  isPublic: false,
  heartCount: 0,
  imageUrls: [],
  updatedAt: new Date(2026, 2, 15),
  ...over,
})

describe('InsightsView', () => {
  it('renders spinner while loading', () => {
    useNotesMock.mockReturnValue({ notes: [], loading: true })
    const { container } = render(<InsightsView />)
    expect(container.querySelector('.animate-spin')).toBeInTheDocument()
  })

  it('renders empty state when there are no notes', () => {
    useNotesMock.mockReturnValue({ notes: [], loading: false })
    render(<InsightsView />)
    expect(screen.getByText('No Insights Yet')).toBeInTheDocument()
  })

  it('computes totals, consecutive week streak with break, top preachers, and top tags', () => {
    const baseTime = 2900 * WEEK_MS + 1000 // exact week boundary + 1s
    useNotesMock.mockReturnValue({
      loading: false,
      notes: [
        makeNote({ docId: '1', preacher: 'Pastor Bob', tags: ['grace', 'john'], content: 'one two three four', sermonDate: new Date(baseTime) }),
        makeNote({ docId: '2', preacher: 'Pastor Bob', tags: ['grace', 'faith'], content: 'five six', sermonDate: new Date(baseTime - WEEK_MS) }),
        makeNote({ docId: '3', preacher: 'Pastor Alice', tags: ['hope'], content: 'seven', sermonDate: new Date(baseTime - 2 * WEEK_MS) }),
        // Gap of 3 weeks breaks the streak (streak should be 3, not 4)
        makeNote({ docId: '4', preacher: 'Pastor Dan', tags: ['love', 'peace', 'joy', 'extra'], content: '', sermonDate: new Date(baseTime - 5 * WEEK_MS) }),
      ],
    })

    render(<InsightsView />)

    // 4 total notes, 7 words, 3-week streak
    expect(screen.getByText('Total Sermons').previousElementSibling).toHaveTextContent('4')
    expect(screen.getByText('Words Written').previousElementSibling).toHaveTextContent('7')
    expect(screen.getByText('Week Streak').previousElementSibling).toHaveTextContent('3')
    expect(screen.getByText('Avg per Week').previousElementSibling).toHaveTextContent('1')

    expect(screen.getByText('Pastor Bob')).toBeInTheDocument()
    expect(screen.getByText('2 sermons')).toBeInTheDocument()
    expect(screen.getByText('Pastor Alice')).toBeInTheDocument()
    expect(screen.getByText('#grace')).toBeInTheDocument()
    expect(screen.getByText('Tag Cloud Preview')).toBeInTheDocument()
  })

  it('shows fallbacks when notes have no preachers or tags', () => {
    useNotesMock.mockReturnValue({
      loading: false,
      notes: [makeNote({ preacher: '', tags: [], content: 'hello world' })],
    })
    render(<InsightsView />)

    expect(screen.getByText('No preachers recorded.')).toBeInTheDocument()
    expect(screen.getByText('No tags created.')).toBeInTheDocument()
  })
})
