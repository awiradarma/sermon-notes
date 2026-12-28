import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'

const fs = vi.hoisted(() => ({
  collection: vi.fn(),
  doc: vi.fn(),
  setDoc: vi.fn(),
  getDoc: vi.fn(),
  updateDoc: vi.fn(),
  deleteDoc: vi.fn(),
  query: vi.fn(),
  where: vi.fn(),
  orderBy: vi.fn(),
  limit: vi.fn(),
  onSnapshot: vi.fn(),
  serverTimestamp: vi.fn(),
  Timestamp: { fromDate: vi.fn() },
  increment: vi.fn(),
}))
const useAuthMock = vi.hoisted(() => vi.fn())

vi.mock('firebase/firestore', () => fs)
vi.mock('./firebase', () => ({ db: { __db: true } }))
vi.mock('../components/auth/AuthProvider', () => ({ useAuth: useAuthMock }))

import {
  mapNote,
  usePublicNotes,
  useNotes,
  useUserProfile,
  saveMetadataToProfile,
  fetchUserProfile,
  resolveDisplayName,
  getDefaultAdvancedViews,
} from './hooks'
import { resetNoteSyncStatus, useNoteSyncStatus } from './noteSyncStatus'
import { resetPendingNoteEditsMemory } from './pendingNoteEdits'

const user = { uid: 'user-1' }

type SnapshotCb = (snap: {
  docs: unknown[]
  metadata?: { hasPendingWrites?: boolean }
  docChanges?: () => unknown[]
}) => void
type ErrorCb = (err: Error) => void

const snapDoc = (id: string, data: Record<string, unknown>) => ({ id, data: () => data })

const noteData = (over: Record<string, unknown> = {}) => ({
  userId: 'user-1',
  title: 'Grace',
  preacher: 'Pastor Bob',
  verses: [],
  tags: [],
  content: '<p>hi</p>',
  isPublic: false,
  heartCount: 0,
  imageUrls: [],
  sermonDate: { toDate: () => new Date('2026-03-01T12:00:00Z') },
  updatedAt: { toDate: () => new Date('2026-03-02T12:00:00Z') },
  ...over,
})

beforeEach(() => {
  window.localStorage.clear()
  resetPendingNoteEditsMemory()
  resetNoteSyncStatus()
  fs.collection.mockImplementation((_db: unknown, name: string) => ({ _col: name }))
  fs.doc.mockImplementation((a: { _col?: string }, ...rest: string[]) =>
    a && '_col' in a ? { id: 'auto-id' } : { id: rest[rest.length - 1], path: rest.join('/') },
  )
  fs.query.mockImplementation((...args: unknown[]) => ({ query: args }))
  fs.where.mockImplementation((...args: unknown[]) => ({ where: args }))
  fs.orderBy.mockImplementation((...args: unknown[]) => ({ orderBy: args }))
  fs.limit.mockImplementation((...args: unknown[]) => ({ limit: args }))
  fs.serverTimestamp.mockReturnValue('SERVER_TS')
  fs.Timestamp.fromDate.mockImplementation((d: Date) => ({ __ts: d }))
  fs.increment.mockImplementation((n: number) => ({ __inc: n }))
  fs.setDoc.mockResolvedValue(undefined)
  fs.updateDoc.mockResolvedValue(undefined)
  fs.deleteDoc.mockResolvedValue(undefined)
  fs.getDoc.mockResolvedValue({ exists: () => false })
  fs.onSnapshot.mockImplementation(() => vi.fn())
  useAuthMock.mockReturnValue({ user, loading: false })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('mapNote', () => {
  it('maps Firestore Timestamps via toDate and sets docId', () => {
    const note = mapNote(snapDoc('abc', noteData()))
    expect(note.docId).toBe('abc')
    expect(note.sermonDate).toEqual(new Date('2026-03-01T12:00:00Z'))
    expect(note.updatedAt).toEqual(new Date('2026-03-02T12:00:00Z'))
    expect(note.title).toBe('Grace')
  })

  it('handles plain {seconds} timestamp objects', () => {
    const note = mapNote(snapDoc('a', noteData({ sermonDate: { seconds: 1_700_000_000 } })))
    expect(note.sermonDate.getTime()).toBe(1_700_000_000 * 1000)
  })

  it('falls back to "now" for null timestamps (pending serverTimestamp)', () => {
    const before = Date.now()
    const note = mapNote(snapDoc('a', noteData({ updatedAt: null, sermonDate: undefined })))
    expect(note.updatedAt).toBeInstanceOf(Date)
    expect(note.sermonDate.getTime()).toBeGreaterThanOrEqual(before)
  })

  it('parses ISO strings and epoch numbers', () => {
    const iso = mapNote(snapDoc('a', noteData({ sermonDate: '2026-01-02T00:00:00Z' })))
    expect(iso.sermonDate).toEqual(new Date('2026-01-02T00:00:00Z'))
    const num = mapNote(snapDoc('a', noteData({ sermonDate: 1_700_000_000_000 })))
    expect(num.sermonDate.getTime()).toBe(1_700_000_000_000)
  })

  it('lets the document id win over a docId field in the data', () => {
    expect(mapNote(snapDoc('real', noteData({ docId: 'stale' }))).docId).toBe('real')
  })
})

describe('usePublicNotes', () => {
  it('queries public notes ordered by sermonDate desc with limit(100) when signed in', () => {
    renderHook(() => usePublicNotes())
    expect(fs.where).toHaveBeenCalledWith('isPublic', '==', true)
    expect(fs.orderBy).toHaveBeenCalledWith('sermonDate', 'desc')
    expect(fs.limit).toHaveBeenCalledWith(100)
  })

  it('skips Firestore query and returns empty array when signed out', () => {
    useAuthMock.mockReturnValue({ user: null, loading: false })
    const { result } = renderHook(() => usePublicNotes())
    expect(fs.onSnapshot).not.toHaveBeenCalled()
    expect(result.current.publicNotes).toEqual([])
    expect(result.current.loading).toBe(false)
  })

  it('starts loading, then exposes mapped notes from the snapshot', () => {
    let cb!: SnapshotCb
    fs.onSnapshot.mockImplementation((_q: unknown, onNext: SnapshotCb) => {
      cb = onNext
      return vi.fn()
    })
    const { result } = renderHook(() => usePublicNotes())
    expect(result.current.loading).toBe(true)
    expect(result.current.publicNotes).toEqual([])

    act(() => cb({ docs: [snapDoc('n1', noteData({ isPublic: true }))] }))

    expect(result.current.loading).toBe(false)
    expect(result.current.publicNotes).toHaveLength(1)
    expect(result.current.publicNotes[0].docId).toBe('n1')
  })

  it('stops loading and logs when the listener errors', () => {
    let errCb!: ErrorCb
    fs.onSnapshot.mockImplementation((_q: unknown, _n: SnapshotCb, onErr: ErrorCb) => {
      errCb = onErr
      return vi.fn()
    })
    const { result } = renderHook(() => usePublicNotes())
    act(() => errCb(new Error('permission-denied')))
    expect(result.current.loading).toBe(false)
    expect(console.error).toHaveBeenCalled()
  })

  it('unsubscribes on unmount', () => {
    const unsub = vi.fn()
    fs.onSnapshot.mockReturnValue(unsub)
    const { unmount } = renderHook(() => usePublicNotes())
    unmount()
    expect(unsub).toHaveBeenCalledTimes(1)
  })

  it('likeNote uses atomic Firestore increment(1)', async () => {
    const { result } = renderHook(() => usePublicNotes())
    await act(() => result.current.likeNote('n1'))
    expect(fs.increment).toHaveBeenCalledWith(1)
    expect(fs.updateDoc).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'notes/n1' }),
      { heartCount: { __inc: 1 } },
    )
  })
})

describe('useNotes', () => {
  it('returns no notes and stops loading when signed out, without subscribing', () => {
    useAuthMock.mockReturnValue({ user: null, loading: false })
    const { result } = renderHook(() => useNotes())
    expect(result.current.notes).toEqual([])
    expect(result.current.loading).toBe(false)
    expect(fs.onSnapshot).not.toHaveBeenCalled()
  })

  it("subscribes to the signed-in user's notes only", () => {
    renderHook(() => useNotes())
    expect(fs.where).toHaveBeenCalledWith('userId', '==', 'user-1')
    expect(fs.orderBy).toHaveBeenCalledWith('sermonDate', 'desc')
  })

  it('exposes notes from the snapshot and clears loading', () => {
    let cb!: SnapshotCb
    fs.onSnapshot.mockImplementation((_q: unknown, _opts: unknown, onNext: SnapshotCb) => {
      cb = onNext
      return vi.fn()
    })
    const { result } = renderHook(() => useNotes())
    expect(result.current.loading).toBe(true)
    act(() => cb({ docs: [snapDoc('a', noteData()), snapDoc('b', noteData({ title: 'Mercy' }))] }))
    expect(result.current.notes.map(n => n.title)).toEqual(['Grace', 'Mercy'])
    expect(result.current.loading).toBe(false)
  })

  it('stops loading and logs on listener error', () => {
    let errCb!: ErrorCb
    fs.onSnapshot.mockImplementation((_q: unknown, _opts: unknown, _n: SnapshotCb, onErr: ErrorCb) => {
      errCb = onErr
      return vi.fn()
    })
    const { result } = renderHook(() => useNotes())
    act(() => errCb(new Error('boom')))
    expect(result.current.loading).toBe(false)
    expect(console.error).toHaveBeenCalled()
  })

  it('tracks pending writes and transitions to synced when snapshot metadata confirms', async () => {
    let cb!: SnapshotCb
    fs.onSnapshot.mockImplementation((_q: unknown, opts: unknown, onNext: SnapshotCb) => {
      expect(opts).toEqual({ includeMetadataChanges: true })
      cb = onNext
      return vi.fn()
    })
    // Never-resolving setDoc simulates offline/spotty network with no server ack
    fs.setDoc.mockReturnValue(new Promise(() => {}))

    const { result } = renderHook(() => ({ notes: useNotes(), sync: useNoteSyncStatus() }))

    const ref = await result.current.notes.addNote(
      {
        title: 'Offline Sermon',
        preacher: '',
        sermonDate: new Date('2026-12-28T12:00:00Z'),
        verses: [],
        tags: [],
        content: '<p>Saved locally</p>',
        isPublic: false,
        imageUrls: [],
      },
      'offline-1',
    )
    expect(ref.id).toBe('offline-1')
    expect(result.current.sync.hasPendingWrites).toBe(true)
    expect(result.current.sync.syncError).toBeNull()

    // Snapshot with pending writes stays syncing
    act(() =>
      cb({
        docs: [snapDoc('offline-1', noteData({ title: 'Offline Sermon' }))],
        metadata: { hasPendingWrites: true },
      }),
    )
    expect(result.current.sync.hasPendingWrites).toBe(true)

    // Snapshot after server ack clears pending writes
    act(() =>
      cb({
        docs: [snapDoc('offline-1', noteData({ title: 'Offline Sermon' }))],
        metadata: { hasPendingWrites: false },
      }),
    )
    expect(result.current.sync.hasPendingWrites).toBe(false)
    expect(result.current.sync.syncError).toBeNull()
  })

  it('surfaces real write errors (permission-denied) without treating offline errors as failures', async () => {
    const offlineErr = Object.assign(new Error('offline'), { code: 'unavailable' })
    fs.setDoc.mockRejectedValueOnce(offlineErr)

    const { result } = renderHook(() => ({ notes: useNotes(), sync: useNoteSyncStatus() }))
    await result.current.notes.updateNote('n1', { title: 'Offline Update' })
    await waitFor(() => expect(console.error).toHaveBeenCalled())
    expect(result.current.sync.syncError).toBeNull()
    expect(result.current.sync.hasPendingWrites).toBe(true)

    const permErr = Object.assign(new Error('Missing permissions'), { code: 'permission-denied' })
    fs.setDoc.mockRejectedValueOnce(permErr)
    await result.current.notes.updateNote('n1', { title: 'Denied Update' })
    await waitFor(() =>
      expect(result.current.sync.syncError).toBe('Sync issue: permission denied'),
    )
    expect(result.current.sync.hasPendingWrites).toBe(false)
  })

  it('offline manual Save queues exactly 1 note mutation and 0 profile mutations; offline autosave dispatches 0 writes', async () => {
    const origOnLine = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine')
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    try {
      const { result } = renderHook(() => useNotes())
      const note = {
        title: 'Airplane Sermon',
        preacher: 'Pastor Bob',
        sermonDate: new Date('2026-12-28T12:00:00Z'),
        verses: ['John 3:16'],
        tags: ['grace', 'john'],
        content: '<p>Saved offline</p>',
        scriptureContent: null,
        bibleVersion: 'ESV',
        isPublic: false,
        imageUrls: [],
      }

      // Autosave while offline must dispatch ZERO Firestore writes and ZERO profile lookups
      await result.current.addNote(note, 'air-1', { isAutosave: true })
      await result.current.updateNote('air-1', { content: '<p>Edit 2</p>', preacher: 'Pastor Bob', tags: ['grace'] }, { isAutosave: true })
      expect(fs.setDoc).not.toHaveBeenCalled()
      expect(fs.getDoc).not.toHaveBeenCalled()
      expect(fs.updateDoc).not.toHaveBeenCalled()

      // Manual Save while offline queues exactly ONE note mutation and ZERO profile mutations
      await result.current.addNote(note, 'air-1')
      expect(fs.setDoc).toHaveBeenCalledTimes(1)
      expect(fs.setDoc.mock.calls[0][0]).toEqual(expect.objectContaining({ path: 'notes/air-1' }))
      expect(fs.setDoc.mock.calls[0][1].scriptureContent).toBeNull()
      expect(fs.getDoc).not.toHaveBeenCalled()
      expect(fs.updateDoc).not.toHaveBeenCalled()
    } finally {
      delete (navigator as { onLine?: boolean }).onLine
      if (origOnLine) Object.defineProperty(Navigator.prototype, 'onLine', origOnLine)
    }
  })

  it('coalesces online autosaves to at most one pending write per note until acked', async () => {
    let cb!: SnapshotCb
    fs.onSnapshot.mockImplementation((_q: unknown, _opts: unknown, onNext: SnapshotCb) => {
      cb = onNext
      return vi.fn()
    })
    fs.setDoc.mockReturnValue(new Promise(() => {}))

    const { result } = renderHook(() => useNotes())

    // 3 consecutive online autosaves while the first write is still pending -> only 1 setDoc!
    await result.current.updateNote('coal-1', { content: '<p>v1</p>' }, { isAutosave: true })
    await result.current.updateNote('coal-1', { content: '<p>v2</p>' }, { isAutosave: true })
    await result.current.updateNote('coal-1', { content: '<p>v3</p>' }, { isAutosave: true })
    expect(fs.setDoc).toHaveBeenCalledTimes(1)

    // Snapshot confirms pending write cleared -> next autosave proceeds
    act(() =>
      cb({
        docs: [snapDoc('coal-1', noteData({ content: '<p>v1</p>' }))],
        metadata: { hasPendingWrites: false },
        docChanges: () => [{ type: 'modified' }],
      }),
    )
    await result.current.updateNote('coal-1', { content: '<p>v4</p>' }, { isAutosave: true })
    expect(fs.setDoc).toHaveBeenCalledTimes(2)
  })

  it('deduplicates concurrent useNotes listeners to 1 onSnapshot and skips re-renders on metadata-only snapshots', () => {
    let cb!: SnapshotCb
    const unsub = vi.fn()
    fs.onSnapshot.mockImplementation((_q: unknown, _opts: unknown, onNext: SnapshotCb) => {
      cb = onNext
      return unsub
    })

    let appRenders = 0
    let libraryRenders = 0
    const appHook = renderHook(() => {
      appRenders += 1
      return useNotes()
    })
    const libraryHook = renderHook(() => {
      libraryRenders += 1
      return useNotes()
    })
    const syncHook = renderHook(() => useNoteSyncStatus())

    // Two concurrent useNotes() callers (App + LibraryView) share ONE Firestore listener
    expect(fs.onSnapshot).toHaveBeenCalledTimes(1)

    // Initial snapshot with pending write delivers notes to both consumers
    act(() =>
      cb({
        docs: [snapDoc('a', noteData())],
        metadata: { hasPendingWrites: true },
        docChanges: () => [{ type: 'added' }],
      }),
    )
    expect(appHook.result.current.loading).toBe(false)
    expect(libraryHook.result.current.loading).toBe(false)
    expect(libraryHook.result.current.notes).toHaveLength(1)
    expect(syncHook.result.current.hasPendingWrites).toBe(true)

    const appRendersAfterLoad = appRenders
    const libraryRendersAfterLoad = libraryRenders

    // Metadata-only snapshots (docChanges === []) update sync status with ZERO note-consumer re-renders
    act(() =>
      cb({
        docs: [snapDoc('a', noteData())],
        metadata: { hasPendingWrites: false },
        docChanges: () => [],
      }),
    )
    act(() =>
      cb({
        docs: [snapDoc('a', noteData())],
        metadata: { hasPendingWrites: true },
        docChanges: () => [],
      }),
    )
    act(() =>
      cb({
        docs: [snapDoc('a', noteData())],
        metadata: { hasPendingWrites: false },
        docChanges: () => [],
      }),
    )
    expect(syncHook.result.current.hasPendingWrites).toBe(false)
    expect(appRenders).toBe(appRendersAfterLoad)
    expect(libraryRenders).toBe(libraryRendersAfterLoad)

    // Tab switch (unmount LibraryView, mount another tab) keeps single listener alive with instant notes
    libraryHook.unmount()
    expect(unsub).not.toHaveBeenCalled()
    const editorHook = renderHook(() => useNotes())
    expect(fs.onSnapshot).toHaveBeenCalledTimes(1)
    expect(editorHook.result.current.loading).toBe(false)
    expect(editorHook.result.current.notes).toHaveLength(1)

    // Unsubscribes only when last consumer unmounts
    editorHook.unmount()
    expect(unsub).not.toHaveBeenCalled()
    appHook.unmount()
    expect(unsub).toHaveBeenCalledTimes(1)
  })

  it('unsubscribes on unmount', () => {
    const unsub = vi.fn()
    fs.onSnapshot.mockReturnValue(unsub)
    const { unmount } = renderHook(() => useNotes())
    unmount()
    expect(unsub).toHaveBeenCalled()
  })

  it('generateNoteId returns a fresh Firestore document id', () => {
    const { result } = renderHook(() => useNotes())
    expect(result.current.generateNoteId()).toBe('auto-id')
  })

  describe('addNote', () => {
    const base = {
      title: 'T',
      preacher: '',
      sermonDate: new Date('2026-03-01T12:00:00Z'),
      verses: [],
      tags: [],
      content: '',
      isPublic: false,
      imageUrls: [],
    }

    it('throws when signed out', async () => {
      useAuthMock.mockReturnValue({ user: null, loading: false })
      const { result } = renderHook(() => useNotes())
      await expect(result.current.addNote(base)).rejects.toThrow('Must be logged in')
      expect(fs.setDoc).not.toHaveBeenCalled()
    })

    it('writes the note with owner, zero hearts, server timestamp and merge', async () => {
      const { result } = renderHook(() => useNotes())
      const ref = await result.current.addNote(base, 'my-id')

      expect(ref.id).toBe('my-id')
      expect(fs.setDoc).toHaveBeenCalledTimes(1)
      const [, payload, opts] = fs.setDoc.mock.calls[0]
      expect(payload).toMatchObject({
        title: 'T',
        userId: 'user-1',
        heartCount: 0,
        updatedAt: 'SERVER_TS',
        sermonDate: { __ts: base.sermonDate },
      })
      expect(opts).toEqual({ merge: true })
    })

    it('generates an id when none is supplied', async () => {
      const { result } = renderHook(() => useNotes())
      const ref = await result.current.addNote(base)
      expect(ref.id).toBe('auto-id')
    })

    it('does not touch the profile when there is no preacher or tags', async () => {
      const { result } = renderHook(() => useNotes())
      await result.current.addNote(base, 'x')
      expect(fs.getDoc).not.toHaveBeenCalled()
    })

    it('saves preacher and tags to the profile', async () => {
      const { result } = renderHook(() => useNotes())
      await result.current.addNote({ ...base, preacher: 'Pastor Bob', tags: ['john'] }, 'x')
      await waitFor(() =>
        expect(fs.setDoc).toHaveBeenCalledWith(
          expect.objectContaining({ path: 'userProfiles/user-1' }),
          expect.objectContaining({ knownPreachers: ['Pastor Bob'], knownTags: ['john'] }),
        ),
      )
    })

    it('does not fail the note save if the profile update fails', async () => {
      fs.getDoc.mockRejectedValue(new Error('offline'))
      const { result } = renderHook(() => useNotes())
      await expect(
        result.current.addNote({ ...base, preacher: 'Pastor Bob' }, 'x'),
      ).resolves.toBeDefined()
      await waitFor(() => expect(console.error).toHaveBeenCalled())
    })
  })

  describe('updateNote', () => {
    it('throws when signed out', async () => {
      useAuthMock.mockReturnValue({ user: null, loading: false })
      const { result } = renderHook(() => useNotes())
      await expect(result.current.updateNote('n', { title: 'x' })).rejects.toThrow(
        'Must be logged in',
      )
    })

    it('merges updates with a server timestamp', async () => {
      const { result } = renderHook(() => useNotes())
      await result.current.updateNote('n1', { title: 'New' })
      expect(fs.setDoc).toHaveBeenCalledWith(
        expect.objectContaining({ path: 'notes/n1' }),
        { title: 'New', updatedAt: 'SERVER_TS' },
        { merge: true },
      )
    })

    it('converts sermonDate to a Timestamp', async () => {
      const date = new Date('2026-05-05T12:00:00Z')
      const { result } = renderHook(() => useNotes())
      await result.current.updateNote('n1', { sermonDate: date })
      expect(fs.setDoc.mock.calls[0][1].sermonDate).toEqual({ __ts: date })
    })

    it('updates the profile when tags change', async () => {
      const { result } = renderHook(() => useNotes())
      await result.current.updateNote('n1', { tags: ['faith'] })
      await waitFor(() => expect(fs.getDoc).toHaveBeenCalled())
    })

    it('leaves the profile alone for unrelated updates', async () => {
      const { result } = renderHook(() => useNotes())
      await result.current.updateNote('n1', { isPublic: true })
      expect(fs.getDoc).not.toHaveBeenCalled()
    })
  })

  describe('removeNote', () => {
    it('throws when signed out', async () => {
      useAuthMock.mockReturnValue({ user: null, loading: false })
      const { result } = renderHook(() => useNotes())
      await expect(result.current.removeNote('n1')).rejects.toThrow('Must be logged in')
      expect(fs.deleteDoc).not.toHaveBeenCalled()
    })

    it('deletes the note document', async () => {
      const { result } = renderHook(() => useNotes())
      await result.current.removeNote('n1')
      expect(fs.deleteDoc).toHaveBeenCalledWith(expect.objectContaining({ path: 'notes/n1' }))
    })
  })
})

describe('saveMetadataToProfile', () => {
  const existing = (data: Record<string, unknown>) => ({ exists: () => true, data: () => data })

  it('does nothing without a preacher or tags', async () => {
    await saveMetadataToProfile('u', undefined, [])
    await saveMetadataToProfile('u', '   ', undefined)
    expect(fs.getDoc).not.toHaveBeenCalled()
  })

  it('creates a profile when none exists', async () => {
    await saveMetadataToProfile('u', 'Pastor Bob', ['john'])
    expect(fs.setDoc).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'userProfiles/u' }),
      {
        userId: 'u',
        displayName: 'User',
        knownPreachers: ['Pastor Bob'],
        knownTags: ['john'],
        themePreference: 'auto',
      },
    )
  })

  it('creates a profile with empty preachers when only tags are given', async () => {
    await saveMetadataToProfile('u', '', ['faith'])
    expect(fs.setDoc.mock.calls[0][1]).toMatchObject({ knownPreachers: [], knownTags: ['faith'] })
  })

  it('creates a profile with empty tags when only a preacher is given', async () => {
    await saveMetadataToProfile('u', 'Pastor Bob')
    expect(fs.setDoc.mock.calls[0][1]).toMatchObject({
      knownPreachers: ['Pastor Bob'],
      knownTags: [],
    })
  })

  it('appends a new preacher and only the new tags to an existing profile', async () => {
    fs.getDoc.mockResolvedValue(
      existing({ knownPreachers: ['Alice'], knownTags: ['john'] }),
    )
    await saveMetadataToProfile('u', 'Bob', ['john', 'mark'])
    expect(fs.updateDoc).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'userProfiles/u' }),
      { knownPreachers: ['Alice', 'Bob'], knownTags: ['john', 'mark'] },
    )
  })

  it('does not write when nothing is new', async () => {
    fs.getDoc.mockResolvedValue(
      existing({ knownPreachers: ['Alice'], knownTags: ['john'] }),
    )
    await saveMetadataToProfile('u', 'Alice', ['john'])
    expect(fs.updateDoc).not.toHaveBeenCalled()
    expect(fs.setDoc).not.toHaveBeenCalled()
  })

  it('tolerates an existing profile with missing arrays', async () => {
    fs.getDoc.mockResolvedValue(existing({}))
    await saveMetadataToProfile('u', 'Bob', ['x'])
    expect(fs.updateDoc.mock.calls[0][1]).toEqual({
      knownPreachers: ['Bob'],
      knownTags: ['x'],
    })
  })

  it('ignores a blank preacher when updating an existing profile', async () => {
    fs.getDoc.mockResolvedValue(existing({ knownPreachers: [], knownTags: [] }))
    await saveMetadataToProfile('u', '  ', ['x'])
    expect(fs.updateDoc.mock.calls[0][1]).toEqual({ knownTags: ['x'] })
  })
})

describe('fetchUserProfile', () => {
  it('returns the profile data when it exists', async () => {
    fs.getDoc.mockResolvedValue({
      exists: () => true,
      data: () => ({ userId: 'u', knownPreachers: ['A'], displayName: 'U', themePreference: 'auto' }),
    })
    expect(await fetchUserProfile('u')).toMatchObject({ knownPreachers: ['A'] })
  })

  it('returns null when it does not exist', async () => {
    expect(await fetchUserProfile('u')).toBeNull()
  })
})

describe('resolveDisplayName & getDefaultAdvancedViews', () => {
  it('resolves display name from profile, Firebase user, formatted email, or fallback', () => {
    expect(resolveDisplayName({ email: 'jane.doe@church.org' }, { displayName: 'Jane D.' })).toBe('Jane D.')
    expect(resolveDisplayName({ email: 'jane.doe@church.org' }, { displayName: 'User' })).toBe('Jane Doe')
    expect(resolveDisplayName({ email: 'andre@church.org', displayName: 'Andre P' }, null)).toBe('Andre P')
    expect(resolveDisplayName(null, null)).toBe('Church Member')
  })

  it('defaults advancedViews OFF for all new accounts when no stored preference exists', () => {
    expect(getDefaultAdvancedViews({ email: 'andre@church.org' })).toBe(false)
    expect(getDefaultAdvancedViews({ email: 'andre.test@yahoo.com' })).toBe(false)
    expect(getDefaultAdvancedViews({ email: 'sarah@church.org' })).toBe(false)
    expect(getDefaultAdvancedViews({ email: 'newmember@example.com' })).toBe(false)
    expect(getDefaultAdvancedViews(null)).toBe(false)
  })

  it('keeps fresh accounts in calm/simple mode while preserving existing users stored advancedViews=true', () => {
    localStorage.clear()
    let cb!: (snap: { exists: () => boolean; data: () => Record<string, unknown> }) => void
    fs.onSnapshot.mockImplementation((_ref: unknown, onNext: typeof cb) => {
      cb = onNext
      return vi.fn()
    })

    // Fresh Yahoo test account (even with "andre" in email) with no stored preference -> OFF
    useAuthMock.mockReturnValue({
      user: { uid: 'fresh-yahoo', email: 'andre.test@yahoo.com' },
      loading: false,
    })
    const { result: freshResult } = renderHook(() => useUserProfile())
    act(() => cb({ exists: () => false, data: () => ({}) }))
    expect(freshResult.current.advancedViews).toBe(false)

    // Existing account with stored advancedViews: true in Firestore -> preserved ON
    useAuthMock.mockReturnValue({
      user: { uid: 'existing-u1', email: 'andre@church.org' },
      loading: false,
    })
    const { result: existingResult } = renderHook(() => useUserProfile())
    act(() =>
      cb({
        exists: () => true,
        data: () => ({
          userId: 'existing-u1',
          displayName: 'Andre',
          knownPreachers: [],
          themePreference: 'auto',
          advancedViews: true,
        }),
      }),
    )
    expect(existingResult.current.advancedViews).toBe(true)
  })
})
