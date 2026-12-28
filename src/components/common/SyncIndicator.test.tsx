import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react'
import { SyncIndicator } from './SyncIndicator'
import { resetNetworkControllerForTests } from '../../lib/networkStatus'
import {
  reconcileSnapshotPendingState,
  resetWriteQueueForTests,
  setActiveSyncUser,
} from '../../lib/writeQueue'
import { upsertPendingWrite, removePendingWrite } from '../../lib/draftStorage'

const fsMocks = vi.hoisted(() => ({
  disableNetwork: vi.fn().mockResolvedValue(undefined),
  enableNetwork: vi.fn().mockResolvedValue(undefined),
  waitForPendingWrites: vi.fn().mockResolvedValue(undefined),
  doc: vi.fn(),
  setDoc: vi.fn().mockResolvedValue(undefined),
  serverTimestamp: vi.fn(() => 'TS'),
  Timestamp: { fromDate: vi.fn((d: Date) => d) },
}))

vi.mock('firebase/firestore', () => fsMocks)
vi.mock('../../lib/firebase', () => ({ db: { __db: true } }))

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
    vi.clearAllMocks()
    fsMocks.disableNetwork.mockResolvedValue(undefined)
    fsMocks.enableNetwork.mockResolvedValue(undefined)
    fsMocks.waitForPendingWrites.mockResolvedValue(undefined)
    fsMocks.setDoc.mockResolvedValue(undefined)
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

  it('shows "Saved on this phone — will sync" when pending writes exist offline, surfaces specific error on Sync now failure, and clears to Synced', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    setOnline(false)
    setActiveSyncUser('u1')
    upsertPendingWrite('u1', 'note-1', 'add', { title: 'Sunday Sermon' })

    render(<SyncIndicator />)
    expect(screen.getByText('Saved on this phone — will sync')).toBeInTheDocument()
    expect(screen.queryByTestId('sync-now-btn')).not.toBeInTheDocument()

    // Simulate reconnect where sync fails -> surfaces specific error (never a silent permanent pill)
    fsMocks.setDoc.mockRejectedValueOnce(
      Object.assign(new Error('Permission denied'), { code: 'permission-denied' }),
    )
    act(() => {
      setOnline(true)
      window.dispatchEvent(new Event('online'))
    })

    await waitFor(() => expect(screen.getByTestId('sync-now-btn')).toBeInTheDocument())
    await waitFor(() =>
      expect(screen.getByTestId('sync-error-message')).toHaveTextContent(/permission-denied/i),
    )

    // Clicking Sync now retries with force enableNetwork and clears to Synced
    fsMocks.setDoc.mockResolvedValueOnce(undefined)
    fireEvent.click(screen.getByTestId('sync-now-btn'))

    await waitFor(() => expect(screen.getByText('Synced')).toBeInTheDocument())
    removePendingWrite('u1', 'note-1')
    reconcileSnapshotPendingState('u1', [{ docId: 'note-1', hasPendingWrites: false }])
  })
})
