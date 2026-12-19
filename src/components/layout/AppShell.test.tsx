import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeProvider } from '../theme-provider'
import { AppShell } from './AppShell'

describe('AppShell', () => {
  const originalVisualViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport')

  afterEach(() => {
    if (originalVisualViewport) {
      Object.defineProperty(window, 'visualViewport', originalVisualViewport)
    } else {
      // @ts-expect-error cleanup test property
      delete window.visualViewport
    }
  })

  it('renders children and triggers tab navigation from desktop and mobile bars', async () => {
    const user = userEvent.setup()
    const setActiveTab = vi.fn()
    render(
      <ThemeProvider defaultTheme="light">
        <AppShell activeTab="home" setActiveTab={setActiveTab}>
          <div>Main Child</div>
        </AppShell>
      </ThemeProvider>,
    )

    expect(screen.getByText('Main Child')).toBeInTheDocument()

    // Desktop nav buttons (first match of each label)
    await user.click(screen.getAllByRole('button', { name: /Graph/i })[0])
    expect(setActiveTab).toHaveBeenCalledWith('graph')

    await user.click(screen.getAllByRole('button', { name: /Community/i })[0])
    expect(setActiveTab).toHaveBeenCalledWith('community')

    await user.click(screen.getAllByRole('button', { name: /Insights/i })[0])
    expect(setActiveTab).toHaveBeenCalledWith('insights')

    await user.click(screen.getAllByRole('button', { name: /Settings/i })[0])
    expect(setActiveTab).toHaveBeenCalledWith('settings')

    await user.click(screen.getByRole('button', { name: /Write/i }))
    expect(setActiveTab).toHaveBeenCalledWith('write')

    await user.click(screen.getAllByRole('button', { name: /Library/i })[0])
    expect(setActiveTab).toHaveBeenCalledWith('home')
  })

  it('toggles theme between light and dark', async () => {
    const user = userEvent.setup()
    render(
      <ThemeProvider defaultTheme="light">
        <AppShell>
          <div />
        </AppShell>
      </ThemeProvider>,
    )

    const toggle = screen.getByTitle('Toggle Theme')
    expect(toggle).toHaveTextContent('☀️')

    await user.click(toggle)
    expect(toggle).toHaveTextContent('🌙')

    await user.click(toggle)
    expect(toggle).toHaveTextContent('☀️')
  })

  it('hides mobile bottom nav and removes bottom padding when an input is focused', () => {
    vi.useFakeTimers()
    const { container } = render(
      <ThemeProvider defaultTheme="light">
        <AppShell activeTab="write">
          <input aria-label="Sermon input" />
        </AppShell>
      </ThemeProvider>,
    )

    const input = screen.getByLabelText('Sermon input')
    const main = container.querySelector('main')!
    expect(main.className).toContain('pb-20')

    act(() => {
      input.focus()
      fireEvent.focusIn(input)
    })
    expect(main.className).toContain('pb-0')

    act(() => {
      input.blur()
      fireEvent.focusOut(input)
      vi.advanceTimersByTime(150)
    })
    expect(main.className).toContain('pb-20')
  })

  it('marks keyboard visible when visualViewport shrinks below 85% of innerHeight', () => {
    const listeners: Record<string, () => void> = {}
    const vv = {
      height: 800,
      addEventListener: vi.fn((ev: string, fn: () => void) => {
        listeners[ev] = fn
      }),
      removeEventListener: vi.fn(),
    }
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })

    const { container, unmount } = render(
      <ThemeProvider defaultTheme="light">
        <AppShell>
          <div />
        </AppShell>
      </ThemeProvider>,
    )

    const main = container.querySelector('main')!
    expect(main.className).toContain('pb-20')

    act(() => {
      vv.height = 500
      listeners.resize()
    })
    expect(main.className).toContain('pb-0')

    unmount()
    expect(vv.removeEventListener).toHaveBeenCalledWith('resize', expect.any(Function))
  })

  it('uses full-width main container without max-w constraint on all tabs so desktop scrollbars sit at window edge', () => {
    for (const tab of ['plan', 'home', 'community', 'insights', 'graph', 'settings']) {
      const { container, unmount } = render(
        <ThemeProvider defaultTheme="light">
          <AppShell activeTab={tab}>
            <div />
          </AppShell>
        </ThemeProvider>,
      )
      const mainClass = container.querySelector('main')!.className
      expect(mainClass).toContain('w-full')
      expect(mainClass).not.toContain('max-w-')
      unmount()
    }
  })
})
