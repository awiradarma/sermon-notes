import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react'

const fsMocks = vi.hoisted(() => ({
  disableNetwork: vi.fn().mockResolvedValue(undefined),
  enableNetwork: vi.fn().mockResolvedValue(undefined),
  waitForPendingWrites: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('firebase/firestore', () => fsMocks)
vi.mock('../../lib/firebase', () => ({ db: { __db: true } }))

import { SyncIndicator } from './SyncIndicator'
import { emitNoteSyncStatus, resetNoteSyncStatus } from '../../lib/noteSyncStatus'
import {
  resetFirestoreNetworkForTests,
  setManualReconnect,
  syncFirestoreNetwork,
} from '../../lib/firestoreNetwork'

describe('SyncIndicator', () => {
  const originalOnLine = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine')

  const setOnline = (value: boolean) => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => value,
    })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    resetNoteSyncStatus()
    resetFirestoreNetworkForTests()
  })

  afterEach(() => {
    window.localStorage.clear()
    resetNoteSyncStatus()
    resetFirestoreNetworkForTests()
    delete (navigator as { onLine?: boolean }).onLine
    if (originalOnLine) {
      Object.defineProperty(Navigator.prototype, 'onLine', originalOnLine)
    }
  })

  it('renders Synced when navigator.onLine is true', () => {
    setOnline(true)
    render(<SyncIndicator />)
    expect(screen.getByText('Synced')).toBeInTheDocument()
  })

  it('renders Offline indicator when navigator.onLine is false and manual reconnect is OFF', () => {
    setManualReconnect(false)
    setOnline(false)
    render(<SyncIndicator />)
    expect(screen.getByText('Offline (Saved locally)')).toBeInTheDocument()
  })

  it('reacts to window offline and online events when manual reconnect is OFF', () => {
    setManualReconnect(false)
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

  it('shows Saved — syncing while writes are pending (online or offline) and Synced once confirmed when manual reconnect is OFF', () => {
    setManualReconnect(false)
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

  it('in default manual-reconnect mode (unset localStorage): shows "Offline — tap Sync now", stays paused if still offline, and enables+flushes on tap when online', async () => {
    setOnline(false)
    await syncFirestoreNetwork('offline')

    render(<SyncIndicator />)
    const syncBtn = screen.getByRole('button', { name: /Offline — tap Sync now/i })
    expect(syncBtn).toBeInTheDocument()

    // Tap while still offline -> stays paused with honest status, never calls enableNetwork
    fireEvent.click(syncBtn)
    expect(screen.getByRole('button', { name: /Still offline — tap Sync now/i })).toBeInTheDocument()
    expect(fsMocks.enableNetwork).not.toHaveBeenCalled()

    // Reconnect network -> stays paused until user taps Sync now
    setOnline(true)
    await act(async () => {
      window.dispatchEvent(new Event('online'))
      await syncFirestoreNetwork('online')
    })
    expect(screen.getByRole('button', { name: /Offline — tap Sync now/i })).toBeInTheDocument()
    expect(fsMocks.enableNetwork).not.toHaveBeenCalled()

    // Tap Sync now -> enables network + flushes once and returns to Synced
    fireEvent.click(screen.getByRole('button', { name: /Offline — tap Sync now/i }))
    await waitFor(() => {
      expect(fsMocks.enableNetwork).toHaveBeenCalledTimes(1)
      expect(fsMocks.waitForPendingWrites).toHaveBeenCalledTimes(1)
    })
    expect(screen.getByText('Synced')).toBeInTheDocument()
  })
})
