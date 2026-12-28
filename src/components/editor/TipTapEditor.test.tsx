import { describe, it, expect, vi } from 'vitest'
import { createRef } from 'react'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TipTapEditor, type TipTapEditorHandle } from './TipTapEditor'

describe('TipTapEditor', () => {
  it('renders initial HTML content and toolbar buttons', async () => {
    render(<TipTapEditor content="<p>Sermon intro</p>" onChange={vi.fn()} />)

    expect(await screen.findByText('Sermon intro')).toBeInTheDocument()
    for (const title of [
      'Bold',
      'Italic',
      'Heading 2',
      'Heading 3',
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

    await user.click(screen.getByTitle('Heading 2'))
    expect(onChange).toHaveBeenCalled()
    expect(onChange.mock.calls.at(-1)?.[0]).toContain('<h2>')

    await user.click(screen.getByTitle('Heading 3'))
    expect(onChange.mock.calls.at(-1)?.[0]).toContain('<h3>')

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

  it('docks formatting toolbar sticky above keyboard while focused on mobile (375px) and returns inline on blur', async () => {
    const origWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 })
    try {
      const onFocusChange = vi.fn()
      const { container } = render(
        <TipTapEditor
          content="<p>Mobile typing</p>"
          onChange={vi.fn()}
          onFocusChange={onFocusChange}
        />,
      )
      await screen.findByText('Mobile typing')

      const toolbar = screen.getByTestId('formatting-toolbar')
      const proseMirror = container.querySelector('.ProseMirror') as HTMLElement

      expect(toolbar).toHaveAttribute('data-sticky-mode', 'inline')

      fireEvent.focus(proseMirror)
      await waitFor(() => {
        expect(toolbar).toHaveAttribute('data-sticky-mode', 'keyboard')
      })
      expect(toolbar.className).toContain('fixed')
      expect(onFocusChange).toHaveBeenCalledWith(true)

      fireEvent.blur(proseMirror)
      await waitFor(() => {
        expect(toolbar).toHaveAttribute('data-sticky-mode', 'inline')
      })
      expect(onFocusChange).toHaveBeenCalledWith(false)
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth })
    }
  })

  it('renders slim 40px bottom toolbar in phoneFocusMode with Passage, overflow formatting, Done, >=16px floor, and caret/scroll snapshot restore', async () => {
    const user = userEvent.setup()
    const onPassageClick = vi.fn()
    const onDone = vi.fn()
    const editorRef = createRef<TipTapEditorHandle>()

    const { container } = render(
      <TipTapEditor
        ref={editorRef}
        content="<p>Hello Christmas Eve</p>"
        onChange={vi.fn()}
        phoneFocusMode={true}
        isPhoneViewport={true}
        passageAction={{ label: 'Passage', hasPassage: true, onClick: onPassageClick }}
        onDone={onDone}
      />,
    )
    await screen.findByText('Hello Christmas Eve')

    const toolbar = screen.getByTestId('formatting-toolbar')
    expect(toolbar).toHaveAttribute('data-sticky-mode', 'keyboard')
    expect(toolbar.className).toContain('h-10')
    expect(toolbar.className).toContain('order-2')

    // Writing area uses flex-1 min-h-0 overflow-y-auto without min-h-[55vh]
    const writingArea = screen.getByTestId('editor-writing-area')
    expect(writingArea.className).toContain('flex-1')
    expect(writingArea.className).toContain('min-h-0')
    expect(writingArea.className).not.toContain('min-h-[55vh]')
    expect(writingArea.className).toContain('prose-base')

    // Passage button invokes callback
    await user.click(screen.getByTestId('toolbar-passage-btn'))
    expect(onPassageClick).toHaveBeenCalledTimes(1)

    // More formatting popover reveals Heading 2, Heading 3, Numbered List, Quote, Font Size
    await user.click(screen.getByRole('button', { name: 'More formatting' }))
    expect(screen.getByTestId('more-formatting-popover')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Heading 2' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Heading 3' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Heading 1' })).not.toBeInTheDocument()
    // Cycling font size on phone never drops below prose-base (16px)
    const fontBtn = screen.getByRole('button', { name: 'Change Font Size' })
    await user.click(fontBtn)
    expect(writingArea.className).toContain('prose-lg')
    await user.click(fontBtn)
    expect(writingArea.className).toContain('prose-xl')
    await user.click(fontBtn)
    expect(writingArea.className).toContain('prose-base')

    // Capture & restore state preserves scrollTop and selection without remounting ProseMirror
    writingArea.scrollTop = 140
    const snap = editorRef.current?.captureState()
    expect(snap).toMatchObject({ scrollTop: 140 })
    writingArea.scrollTop = 0
    editorRef.current?.restoreState(snap!)
    expect(writingArea.scrollTop).toBe(140)
    expect(container.querySelector('.ProseMirror')).toBeInTheDocument()

    // Done calls onDone
    await user.click(screen.getByTestId('keyboard-done-btn'))
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('preserves Apple-Notes-style rich HTML (headings, nested ul/li, bold, italic) on paste without blanking or losing content', async () => {
    const onChange = vi.fn()
    const { container } = render(<TipTapEditor content="<p>Existing intro</p>" onChange={onChange} />)
    await screen.findByText('Existing intro')

    const proseMirror = container.querySelector('.ProseMirror') as HTMLElement
    expect(proseMirror).toBeInTheDocument()

    const appleNotesHtml = [
      '<h2>Main Point: Grace in Suffering</h2>',
      '<h3>Application</h3>',
      '<ul>',
      '<li><p><b>Anchor</b> your hope in <i>Christ</i></p>',
      '<ul><li><p>Nested takeaway <strong>bold detail</strong></p></li></ul>',
      '</li>',
      '</ul>',
    ].join('')

    const pasteEvent = new Event('paste', { bubbles: true, cancelable: true }) as Event & {
      clipboardData: { getData: (type: string) => string; types: string[] }
    }
    Object.defineProperty(pasteEvent, 'clipboardData', {
      value: {
        types: ['text/html', 'text/plain'],
        getData: (type: string) => {
          if (type === 'text/html') return appleNotesHtml
          if (type === 'text/plain') return 'Main Point: Grace in Suffering'
          return ''
        },
      },
    })

    fireEvent.focus(proseMirror)
    fireEvent(proseMirror, pasteEvent)

    await waitFor(() => expect(onChange).toHaveBeenCalled())
    const latestHtml = onChange.mock.calls.at(-1)?.[0] as string
    expect(latestHtml).toContain('<h2>Main Point: Grace in Suffering</h2>')
    expect(latestHtml).toContain('<h3>Application</h3>')
    expect(latestHtml).toContain('<ul>')
    expect(latestHtml).toContain('<li>')
    expect(latestHtml).toContain('<strong>Anchor</strong>')
    expect(latestHtml).toContain('<em>Christ</em>')
    expect(latestHtml).toContain('Nested takeaway')
    expect(latestHtml).toContain('<strong>bold detail</strong>')
    // Existing content was not wiped blank
    expect(proseMirror.textContent).toContain('Main Point: Grace in Suffering')
    expect(proseMirror.textContent).toContain('Nested takeaway')
  })
})
