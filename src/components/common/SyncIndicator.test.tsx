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

  it('opens SyncDetailSheet on phone viewport (375px) when tapping Sync issue, shows exact code+message & pending title, and Copy diagnostics excludes note/scripture content', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const origWidth = window.innerWidth
    const writeTextMock = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 })
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextMock },
    })

    try {
      setOnline(false)
      setActiveSyncUser('u1')
      upsertPendingWrite('u1', 'dec27-judge', 'update', {
        title: 'Judge Not?',
        preacher: 'Daniel Mollenkopf',
        verses: ['Matthew 7:1-6'],
        tags: ['matthew'],
        content: '<p>PRIVATE_SERMON_NOTES_BODY_NEVER_IN_DIAGNOSTICS</p>',
        scriptureContent: '<p>ESV_VERSES_NEVER_IN_DIAGNOSTICS</p>',
        bibleVersion: 'ESV',
      })

      render(<SyncIndicator />)

      // Reconnect triggers a permission-denied error
      fsMocks.setDoc.mockRejectedValueOnce(
        Object.assign(new Error('Missing or insufficient permissions.'), {
          code: 'permission-denied',
        }),
      )
      act(() => {
        setOnline(true)
        window.dispatchEvent(new Event('online'))
      })

      await waitFor(() => expect(screen.getByTestId('sync-status-btn')).toBeInTheDocument())
      expect(screen.getByText('Sync issue')).toBeInTheDocument()

      // Tap "Sync issue" on phone -> opens detail sheet with exact code, message, last attempt, pending title
      fireEvent.click(screen.getByTestId('sync-status-btn'))
      const sheet = await screen.findByTestId('sync-detail-sheet')
      expect(sheet).toBeInTheDocument()
      expect(screen.getByTestId('sync-detail-error-code')).toHaveTextContent('permission-denied')
      expect(screen.getByTestId('sync-detail-error-message')).toHaveTextContent(
        'Missing or insufficient permissions.',
      )
      expect(screen.getByTestId('sync-detail-pending-notes')).toHaveTextContent('Judge Not?')
      expect(screen.getByTestId('sync-detail-last-attempt').textContent).not.toBe(
        'No sync attempt yet',
      )

      // Tap Copy diagnostics -> clipboard receives metadata JSON with ZERO note content / scripture / title text
      fireEvent.click(screen.getByTestId('copy-diagnostics-btn'))
      await waitFor(() => expect(writeTextMock).toHaveBeenCalledTimes(1))
      const copiedText = writeTextMock.mock.calls[0][0] as string
      const parsed = JSON.parse(copiedText)
      expect(parsed.error.code).toBe('permission-denied')
      expect(parsed.isOnline).toBe(true)
      expect(parsed.queuedWritesCount).toBe(1)
      expect(parsed.queuedWrites[0].operation).toBe('update')
      expect(parsed.queuedWrites[0].payloadMeta.titleLength).toBe('Judge Not?'.length)
      expect(parsed.queuedWrites[0].payloadMeta.contentLength).toBe(
        '<p>PRIVATE_SERMON_NOTES_BODY_NEVER_IN_DIAGNOSTICS</p>'.length,
      )
      expect(parsed.queuedWrites[0].payloadMeta.tagsCount).toBe(1)
      expect(parsed.queuedWrites[0].payloadMeta.versesCount).toBe(1)
      expect(parsed.queuedWrites[0].payloadMeta.preacherLength).toBe('Daniel Mollenkopf'.length)
      expect(parsed.firestorePending).toEqual({
        hasPendingWrites: false,
        count: 0,
        noteIds: [],
      })
      // Privacy & ESV hard check: no note body, no scripture text, no note title or preacher in diagnostics
      expect(copiedText).not.toContain('PRIVATE_SERMON_NOTES_BODY_NEVER_IN_DIAGNOSTICS')
      expect(copiedText).not.toContain('ESV_VERSES_NEVER_IN_DIAGNOSTICS')
      expect(copiedText).not.toContain('Judge Not?')
      expect(copiedText).not.toContain('Daniel Mollenkopf')

      // Close sheet cleanly
      fireEvent.click(screen.getByTestId('sync-detail-close'))
      expect(screen.queryByTestId('sync-detail-sheet')).not.toBeInTheDocument()
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth })
    }
  })
})
