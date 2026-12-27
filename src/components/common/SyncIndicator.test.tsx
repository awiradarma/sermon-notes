import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, act, fireEvent } from '@testing-library/react'
import { SyncIndicator } from './SyncIndicator'
import { resetNetworkControllerForTests } from '../../lib/networkStatus'
import { resetWriteQueueForTests, setActiveSyncUser } from '../../lib/writeQueue'
import { upsertPendingWrite, removePendingWrite } from '../../lib/draftStorage'

describe('SyncIndicator', () => {
  const originalOnLine = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine')

  const setOnline = (value: boolean) => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => value,
    })
  }

  beforeEach(() => {
    localStorage.clear()
    setOnline(true)
    resetNetworkControllerForTests()
    resetWriteQueueForTests()
  })

  afterEach(() => {
    if (originalOnLine) {
      Object.defineProperty(Navigator.prototype, 'onLine', originalOnLine)
    }
    resetNetworkControllerForTests()
    resetWriteQueueForTests()
  })

  it('renders Synced when navigator.onLine is true and no writes are pending', () => {
    setOnline(true)
    render(<SyncIndicator />)
    expect(screen.getByText('Synced')).toBeInTheDocument()
  })

  it('renders Offline indicator when navigator.onLine is false with no pending writes', () => {
    setOnline(false)
    render(<SyncIndicator />)
    expect(screen.getByText('Offline (Saved locally)')).toBeInTheDocument()
  })

  it('reacts to window offline and online events', () => {
    setOnline(true)
    render(<SyncIndicator />)
    expect(screen.getByText('Synced')).toBeInTheDocument()

    act(() => {
      setOnline(false)
      window.dispatchEvent(new Event('offline'))
    })
    expect(screen.getByText('Offline (Saved locally)')).toBeInTheDocument()

    act(() => {
      setOnline(true)
      window.dispatchEvent(new Event('online'))
    })
    expect(screen.getByText('Synced')).toBeInTheDocument()
  })

  it('shows "Saved on this phone — will sync" when pending writes exist offline, and manual "Sync now" when online', () => {
    setOnline(false)
    setActiveSyncUser('u1')
    upsertPendingWrite('u1', 'note-1', 'add', { title: 'Sunday Sermon' })

    render(<SyncIndicator />)
    expect(screen.getByText('Saved on this phone — will sync')).toBeInTheDocument()
    expect(screen.queryByTestId('sync-now-btn')).not.toBeInTheDocument()

    // Come online while pending write is still waiting -> shows manual Sync now button
    act(() => {
      setOnline(true)
      window.dispatchEvent(new Event('online'))
    })
    expect(screen.getByTestId('sync-now-btn')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('sync-now-btn'))

    // Once pending write is cleared -> flips to Synced
    act(() => {
      removePendingWrite('u1', 'note-1')
    })
    expect(screen.getByText('Synced')).toBeInTheDocument()
    expect(vi.isMockFunction(fireEvent.click)).toBe(false)
  })
})
