import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import { SyncIndicator } from './SyncIndicator'
import { emitNoteSyncStatus, resetNoteSyncStatus } from '../../lib/noteSyncStatus'

describe('SyncIndicator', () => {
  const originalOnLine = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine')

  const setOnline = (value: boolean) => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => value,
    })
  }

  beforeEach(() => {
    resetNoteSyncStatus()
  })

  afterEach(() => {
    resetNoteSyncStatus()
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

  it('shows Saved — syncing while writes are pending (online or offline) and Synced once confirmed', () => {
    setOnline(false)
    render(<SyncIndicator />)
    expect(screen.getByText('Offline (Saved locally)')).toBeInTheDocument()

    act(() => emitNoteSyncStatus({ hasPendingWrites: true, syncError: null }))
    expect(screen.getByText('Saved — syncing')).toBeInTheDocument()

    setOnline(true)
    act(() => {
      window.dispatchEvent(new Event('online'))
      emitNoteSyncStatus({ hasPendingWrites: false })
    })
    expect(screen.getByText('Synced')).toBeInTheDocument()
  })

  it('surfaces real write errors as alert text', () => {
    setOnline(true)
    render(<SyncIndicator />)
    act(() => emitNoteSyncStatus({ hasPendingWrites: false, syncError: 'Sync issue: permission denied' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Sync issue: permission denied')
  })
})
