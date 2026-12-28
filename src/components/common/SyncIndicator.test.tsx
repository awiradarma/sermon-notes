import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import { SyncIndicator } from './SyncIndicator'

describe('SyncIndicator', () => {
  const originalOnLine = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine')

  const setOnline = (value: boolean) => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => value,
    })
  }

  afterEach(() => {
    if (originalOnLine) {
      Object.defineProperty(Navigator.prototype, 'onLine', originalOnLine)
    }
  })

  it('renders Synced when navigator.onLine is true', () => {
    setOnline(true)
    render(<SyncIndicator />)
    expect(screen.getByText('Synced')).toBeInTheDocument()
  })

  it('renders Offline indicator when navigator.onLine is false', () => {
    setOnline(false)
    render(<SyncIndicator />)
    expect(screen.getByText('Offline (Saved locally)')).toBeInTheDocument()
  })

  it('reacts to window offline and online events', () => {
    setOnline(true)
    render(<SyncIndicator />)
    expect(screen.getByText('Synced')).toBeInTheDocument()

    act(() => {
      window.dispatchEvent(new Event('offline'))
    })
    expect(screen.getByText('Offline (Saved locally)')).toBeInTheDocument()

    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    expect(screen.getByText('Synced')).toBeInTheDocument()
  })
})
