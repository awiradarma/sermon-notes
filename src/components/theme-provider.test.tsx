import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ThemeProvider, useTheme } from './theme-provider'

function ThemeConsumer() {
  const { theme, setTheme } = useTheme()
  return (
    <div>
      <span data-testid="current-theme">{theme}</span>
      <button onClick={() => setTheme('dark')}>Dark</button>
      <button onClick={() => setTheme('light')}>Light</button>
      <button onClick={() => setTheme('system')}>System</button>
    </div>
  )
}

describe('ThemeProvider', () => {
  beforeEach(() => {
    document.documentElement.classList.remove('light', 'dark')
    window.matchMedia = vi.fn().mockReturnValue({ matches: false })
  })

  it('applies system light theme by default when prefers-color-scheme is light', () => {
    render(
      <ThemeProvider>
        <ThemeConsumer />
      </ThemeProvider>,
    )
    expect(screen.getByTestId('current-theme')).toHaveTextContent('system')
    expect(document.documentElement.classList.contains('light')).toBe(true)
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })

  it('applies system dark theme when prefers-color-scheme matches dark', () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true })
    render(
      <ThemeProvider defaultTheme="system">
        <ThemeConsumer />
      </ThemeProvider>,
    )
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it('reads initial theme from localStorage using custom storageKey', () => {
    localStorage.setItem('custom-key', 'dark')
    render(
      <ThemeProvider storageKey="custom-key" defaultTheme="light">
        <ThemeConsumer />
      </ThemeProvider>,
    )
    expect(screen.getByTestId('current-theme')).toHaveTextContent('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it('persists theme changes to localStorage and updates document classList', async () => {
    const user = userEvent.setup()
    render(
      <ThemeProvider storageKey="sanctuary-ui-theme" defaultTheme="light">
        <ThemeConsumer />
      </ThemeProvider>,
    )
    expect(document.documentElement.classList.contains('light')).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Dark' }))
    expect(localStorage.getItem('sanctuary-ui-theme')).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
    expect(document.documentElement.classList.contains('light')).toBe(false)

    await user.click(screen.getByRole('button', { name: 'Light' }))
    expect(localStorage.getItem('sanctuary-ui-theme')).toBe('light')
    expect(document.documentElement.classList.contains('light')).toBe(true)
  })
})
