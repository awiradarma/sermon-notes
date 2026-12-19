import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { Note } from '../../lib/types'

const useNotesMock = vi.hoisted(() => vi.fn())
const usePlanProgressMock = vi.hoisted(() => vi.fn())
vi.mock('../../lib/hooks', () => ({
  useNotes: useNotesMock,
  usePlanProgress: usePlanProgressMock,
}))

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
  beforeEach(() => {
    usePlanProgressMock.mockReturnValue({
      progress: null,
      startDate: '2027-01-01',
      completedDays: [],
      loading: false,
    })
  })

  it('renders spinner while loading', () => {
    useNotesMock.mockReturnValue({ notes: [], loading: true })
    const { container } = render(<InsightsView />)
    expect(container.querySelector('.animate-spin')).toBeInTheDocument()
  })

  it('renders empty state when there are no notes and no completed plan days', () => {
    useNotesMock.mockReturnValue({ notes: [], loading: false })
    render(<InsightsView />)
    expect(screen.getByText('No Insights Yet')).toBeInTheDocument()
  })

  it('computes totals, consecutive week streak with break, top preachers, and top tags', () => {
    const baseTime = 2900 * WEEK_MS + 1000
    useNotesMock.mockReturnValue({
      loading: false,
      notes: [
        makeNote({ docId: '1', preacher: 'Pastor Bob', tags: ['grace', 'john'], verses: ['John 3:16'], content: 'one two three four', sermonDate: new Date(baseTime) }),
        makeNote({ docId: '2', preacher: 'Pastor Bob', tags: ['grace', 'faith'], verses: ['Genesis 1'], content: 'five six', sermonDate: new Date(baseTime - WEEK_MS) }),
        makeNote({ docId: '3', preacher: 'Pastor Alice', tags: ['hope'], content: 'seven', sermonDate: new Date(baseTime - 2 * WEEK_MS) }),
        makeNote({ docId: '4', preacher: 'Pastor Dan', tags: ['love', 'peace', 'joy', 'extra'], content: '', sermonDate: new Date(baseTime - 5 * WEEK_MS) }),
      ],
    })

    render(<InsightsView />)

    expect(screen.getByText('Total Sermons').previousElementSibling).toHaveTextContent('4')
    expect(screen.getByText('Words Written').previousElementSibling).toHaveTextContent('7')
    expect(screen.getByText('Week Streak').previousElementSibling).toHaveTextContent('3')
    expect(screen.getByText('Avg per Week').previousElementSibling).toHaveTextContent('1')

    expect(screen.getByText('Pastor Bob')).toBeInTheDocument()
    expect(screen.getByText('2 sermons')).toBeInTheDocument()
    expect(screen.getByText('Pastor Alice')).toBeInTheDocument()
    expect(screen.getByText('#grace')).toBeInTheDocument()
    expect(screen.getByText('Tag Cloud Preview')).toBeInTheDocument()
    expect(screen.getByText('Canon Coverage')).toBeInTheDocument()
    expect(screen.getByText(/2 \/ 1,189 chapters/i)).toBeInTheDocument()
  })

  it('renders reading plan progress and merges canon coverage with deduplication', () => {
    useNotesMock.mockReturnValue({
      loading: false,
      notes: [makeNote({ verses: ['Genesis 1:1-5', 'Romans 8:1'] })],
    })
    usePlanProgressMock.mockReturnValue({
      progress: {
        userId: 'u1',
        planId: 'two-year-volume-1',
        startDate: '2027-01-01',
        completedDays: [1, 2],
        updatedAt: new Date(),
      },
      startDate: '2027-01-01',
      completedDays: [1, 2],
      loading: false,
    })

    render(<InsightsView />)

    expect(screen.getByText('Reading Plan Progress')).toBeInTheDocument()
    expect(screen.getByText(/Plan Complete \(2\/365\)/i)).toBeInTheDocument()
    // Gen 1 (deduped) + Gen 2 + Matt 1 + Matt 2 + Rom 8 = 5 unique chapters
    expect(screen.getByText(/5 \/ 1,189 chapters/i)).toBeInTheDocument()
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
