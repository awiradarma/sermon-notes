import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import React from 'react'
import type { Note } from '../../lib/types'

const useNotesMock = vi.hoisted(() => vi.fn())
const usePublicNotesMock = vi.hoisted(() => vi.fn())
const fgCapture = vi.hoisted(() => ({
  props: null as Record<string, unknown> | null,
  zoomToFit: vi.fn(),
}))

vi.mock('../../lib/hooks', () => ({
  useNotes: useNotesMock,
  usePublicNotes: usePublicNotesMock,
}))

vi.mock('react-force-graph-2d', () => ({
  default: React.forwardRef(function ForceGraphMock(
    props: Record<string, unknown>,
    ref: React.ForwardedRef<{ zoomToFit: typeof fgCapture.zoomToFit }>,
  ) {
    React.useLayoutEffect(() => {
      fgCapture.props = props
    })
    React.useImperativeHandle(ref, () => ({ zoomToFit: fgCapture.zoomToFit }))
    return <div data-testid="force-graph-mock" />
  }),
}))

import { GraphView } from './GraphView'

const sampleNotes: Note[] = [
  {
    docId: 'n1',
    userId: 'u1',
    title: 'Faith & Works',
    preacher: 'Pastor Bob',
    sermonDate: new Date(2026, 2, 1),
    verses: ['1 John 1:9', 'James 2:17'],
    tags: ['Faith', 'Grace'],
    seriesTitle: 'Foundations',
    content: '',
    isPublic: true,
    heartCount: 0,
    imageUrls: [],
    updatedAt: new Date(2026, 2, 1),
  },
  {
    docId: 'n2',
    userId: 'u1',
    title: 'Living Hope',
    preacher: 'Pastor Alice',
    sermonDate: new Date(2026, 2, 8),
    verses: ['1 Peter 1:3'],
    tags: ['Hope'],
    seriesTitle: 'Foundations',
    content: '',
    isPublic: true,
    heartCount: 0,
    imageUrls: [],
    updatedAt: new Date(2026, 2, 8),
  },
  {
    docId: 'n3',
    userId: 'u1',
    title: 'Unconnected Sermon',
    preacher: 'Pastor Dan',
    sermonDate: new Date(2026, 2, 15),
    verses: ['Romans 8:1'],
    tags: ['Romans'],
    seriesTitle: 'Other Series',
    content: '',
    isPublic: false,
    heartCount: 0,
    imageUrls: [],
    updatedAt: new Date(2026, 2, 15),
  },
]

type GraphData = {
  nodes: Array<{ id: string; name: string; group: string; color: string; internalId?: string; val: number }>
  links: Array<{ source: string; target: string }>
}

describe('GraphView', () => {
  beforeEach(() => {
    fgCapture.props = null
    useNotesMock.mockReturnValue({ notes: sampleNotes, loading: false })
    usePublicNotesMock.mockReturnValue({ publicNotes: sampleNotes.slice(0, 2), loading: false })
  })

  it('renders spinner while loading', () => {
    useNotesMock.mockReturnValue({ notes: [], loading: true })
    const { container } = render(<GraphView />)
    expect(container.querySelector('.animate-spin')).toBeInTheDocument()
  })

  it('builds graph nodes and links for private notes and respects publicMode', () => {
    const { rerender } = render(<GraphView />)
    const data = fgCapture.props!.graphData as GraphData

    // 3 notes + 3 preachers + 2 series + 4 tags (verses off by default)
    expect(data.nodes.filter(n => n.group === 'note')).toHaveLength(3)
    expect(data.nodes.filter(n => n.group === 'preacher')).toHaveLength(3)
    expect(data.nodes.filter(n => n.group === 'series')).toHaveLength(2)
    expect(data.nodes.filter(n => n.group === 'tag')).toHaveLength(4)
    expect(data.nodes.filter(n => n.group === 'verse')).toHaveLength(0)

    rerender(<GraphView publicMode />)
    const pubData = fgCapture.props!.graphData as GraphData
    expect(pubData.nodes.filter(n => n.group === 'note')).toHaveLength(2)
  })

  it('toggles legend, visibility checkboxes (including verses), and filters by tag, preacher, and book', async () => {
    const user = userEvent.setup()
    render(<GraphView />)

    // Legend toggle
    expect(screen.getByText('Graph Explorer')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Legend/i }))
    expect(screen.queryByText('Graph Explorer')).not.toBeInTheDocument()

    // Open Filters panel and enable Show Verses
    await user.click(screen.getByRole('button', { name: /Filters/i }))
    await user.click(screen.getByLabelText('Show Verses'))

    let data = fgCapture.props!.graphData as GraphData
    expect(data.nodes.filter(n => n.group === 'verse').map(n => n.name)).toEqual(
      expect.arrayContaining(['1 John', 'James', '1 Peter', 'Romans']),
    )

    // Filter by Book ("1 John")
    await user.click(screen.getByRole('button', { name: '1 John' }))
    data = fgCapture.props!.graphData as GraphData
    expect(data.nodes.filter(n => n.group === 'note').map(n => n.internalId)).toEqual(['n1'])
    // Unselect book filter
    await user.click(screen.getByRole('button', { name: '1 John' }))

    // Filter by Tag ("#hope")
    await user.click(screen.getByRole('button', { name: '#hope' }))
    data = fgCapture.props!.graphData as GraphData
    expect(data.nodes.filter(n => n.group === 'note').map(n => n.internalId)).toEqual(['n2'])
    await user.click(screen.getByRole('button', { name: '#hope' }))

    // Filter by Preacher ("Pastor Dan")
    await user.click(screen.getByRole('button', { name: 'Pastor Dan' }))
    data = fgCapture.props!.graphData as GraphData
    expect(data.nodes.filter(n => n.group === 'note').map(n => n.internalId)).toEqual(['n3'])
  })

  it('isolates connected notes on first click, opens note on second click or button, and clears focus', async () => {
    const user = userEvent.setup()
    const onNodeClick = vi.fn()
    render(<GraphView onNodeClick={onNodeClick} />)

    const handleClick = fgCapture.props!.onNodeClick as (node: Record<string, unknown>) => void

    // Clicking a non-note node does nothing
    act(() => handleClick({ group: 'tag', id: 'tag_faith' }))
    expect(screen.queryByRole('button', { name: 'Open Note' })).not.toBeInTheDocument()

    // First click on n1 focuses it and keeps n2 (shared series "Foundations"), drops n3
    act(() => handleClick({ group: 'note', internalId: 'n1' }))
    const focusedData = fgCapture.props!.graphData as GraphData
    expect(focusedData.nodes.filter(n => n.group === 'note').map(n => n.internalId)).toEqual(['n1', 'n2'])
    expect(screen.getByRole('button', { name: 'Open Note' })).toBeInTheDocument()

    // Clicking "Open Note" button calls onNodeClick
    await user.click(screen.getByRole('button', { name: 'Open Note' }))
    expect(onNodeClick).toHaveBeenCalledWith('n1')

    // Second click on already-focused node also triggers onNodeClick
    const latestClick = fgCapture.props!.onNodeClick as (node: Record<string, unknown>) => void
    act(() => latestClick({ group: 'note', internalId: 'n1' }))
    expect(onNodeClick).toHaveBeenCalledTimes(2)

    // Clear Focus restores all 3 notes
    await user.click(screen.getByTitle('Clear Focus'))
    const restoredData = fgCapture.props!.graphData as GraphData
    expect(restoredData.nodes.filter(n => n.group === 'note')).toHaveLength(3)
  })

  it('draws node circles and labels on canvas and triggers zoomToFit after delay', () => {
    vi.useFakeTimers()
    render(<GraphView />)

    const drawNode = fgCapture.props!.nodeCanvasObject as (
      node: Record<string, unknown>,
      ctx: Record<string, unknown>,
      scale: number,
    ) => void
    const ctx = {
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      strokeText: vi.fn(),
      fillText: vi.fn(),
      fillStyle: '',
      strokeStyle: '',
      font: '',
      textAlign: '',
      textBaseline: '',
      lineWidth: 0,
    }

    // Zoomed in: draws label
    drawNode({ x: 10, y: 20, val: 4, color: '#f97316', name: 'Faith & Works' }, ctx, 1)
    expect(ctx.arc).toHaveBeenCalled()
    expect(ctx.fillText).toHaveBeenCalledWith('Faith & Works', 10, expect.any(Number))

    // Zoomed out & unfocused: skips label
    ctx.fillText.mockClear()
    drawNode({ x: 10, y: 20, val: 4, color: '#f97316', name: 'Hidden' }, ctx, 0.2)
    expect(ctx.fillText).not.toHaveBeenCalled()

    // Focused node (val: 10): draws label even zoomed out
    drawNode({ x: 10, y: 20, val: 10, color: '#dc2626', name: 'Focused' }, ctx, 0.2)
    expect(ctx.fillText).toHaveBeenCalledWith('Focused', 10, expect.any(Number))

    // Zoom-to-fit fires after 600ms
    act(() => {
      vi.advanceTimersByTime(650)
    })
    expect(fgCapture.zoomToFit).toHaveBeenCalledWith(400, 50, expect.any(Function))
  })
})
