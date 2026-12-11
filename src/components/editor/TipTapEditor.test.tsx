import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TipTapEditor } from './TipTapEditor'

describe('TipTapEditor', () => {
  it('renders initial HTML content and toolbar buttons', async () => {
    render(<TipTapEditor content="<p>Sermon intro</p>" onChange={vi.fn()} />)

    expect(await screen.findByText('Sermon intro')).toBeInTheDocument()
    for (const title of [
      'Bold',
      'Italic',
      'Heading 1',
      'Heading 2',
      'Bullet List',
      'Numbered List',
      'Quote',
      'Change Font Size',
    ]) {
      expect(screen.getByTitle(title)).toBeInTheDocument()
    }
  })

  it('cycles editor font size classes when clicking Change Font Size', async () => {
    const user = userEvent.setup()
    const { container } = render(<TipTapEditor content="<p>Text</p>" onChange={vi.fn()} />)
    await screen.findByText('Text')

    const proseBox = container.querySelector('.prose')!
    expect(proseBox.className).toContain('prose-base')

    const fontBtn = screen.getByTitle('Change Font Size')
    await user.click(fontBtn)
    expect(proseBox.className).toContain('prose-lg')

    await user.click(fontBtn)
    expect(proseBox.className).toContain('prose-xl')

    await user.click(fontBtn)
    expect(proseBox.className).toContain('prose-sm')

    await user.click(fontBtn)
    expect(proseBox.className).toContain('prose-base')
  })

  it('invokes toolbar formatting commands and notifies onChange', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<TipTapEditor content="<p>Hello</p>" onChange={onChange} />)
    await screen.findByText('Hello')

    await user.click(screen.getByTitle('Heading 1'))
    expect(onChange).toHaveBeenCalled()
    expect(onChange.mock.calls.at(-1)?.[0]).toContain('<h1>')

    await user.click(screen.getByTitle('Heading 2'))
    expect(onChange.mock.calls.at(-1)?.[0]).toContain('<h2>')

    await user.click(screen.getByTitle('Bullet List'))
    expect(onChange.mock.calls.at(-1)?.[0]).toContain('<ul>')

    await user.click(screen.getByTitle('Numbered List'))
    expect(onChange.mock.calls.at(-1)?.[0]).toContain('<ol>')

    // Toggle list off before wrapping in a blockquote
    await user.click(screen.getByTitle('Numbered List'))
    await user.click(screen.getByTitle('Quote'))
    expect(onChange.mock.calls.at(-1)?.[0]).toContain('<blockquote>')

    await user.click(screen.getByTitle('Bold'))
    await user.click(screen.getByTitle('Italic'))
  })

  it('syncs updated content prop into editor when unfocused', async () => {
    const { rerender } = render(<TipTapEditor content="<p>Old</p>" onChange={vi.fn()} />)
    expect(await screen.findByText('Old')).toBeInTheDocument()

    rerender(<TipTapEditor content="<p>Loaded from Firestore</p>" onChange={vi.fn()} />)
    await waitFor(() => {
      expect(screen.getByText('Loaded from Firestore')).toBeInTheDocument()
    })
  })
})
