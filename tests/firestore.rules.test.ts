import { describe, it, beforeAll, afterAll, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing'
import { doc, getDoc, setDoc, updateDoc, deleteDoc, increment } from 'firebase/firestore'

const PROJECT_ID = 'demo-sermon-notes'
const RULES_PATH = resolve(process.cwd(), 'firestore.rules')

let testEnv: RulesTestEnvironment

const validNote = (userId: string, overrides: Record<string, unknown> = {}) => ({
  userId,
  title: 'Grace Alone',
  preacher: 'Pastor Bob',
  sermonDate: new Date('2026-03-01T12:00:00Z'),
  verses: ['Ephesians 2:8'],
  tags: ['grace'],
  content: '<p>Saved by grace</p>',
  isPublic: false,
  heartCount: 0,
  imageUrls: [],
  ...overrides,
})

beforeAll(async () => {
  const [host, portStr] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':')
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host,
      port: Number(portStr),
      rules: readFileSync(RULES_PATH, 'utf8'),
    },
  })
})

beforeEach(async () => {
  await testEnv.clearFirestore()
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    await setDoc(doc(db, 'notes', 'private-alice'), validNote('alice', { isPublic: false, heartCount: 0 }))
    await setDoc(doc(db, 'notes', 'public-alice'), validNote('alice', { isPublic: true, heartCount: 3 }))
    await setDoc(doc(db, 'userProfiles', 'alice'), {
      userId: 'alice',
      displayName: 'Alice',
      knownPreachers: [],
      knownTags: [],
      themePreference: 'auto',
    })
  })
})

afterAll(async () => {
  await testEnv.cleanup()
})

describe('firestore.rules', () => {
  describe('notes read access', () => {
    it('allows anyone to read public notes, but denies private notes to non-owners', async () => {
      const anonDb = testEnv.unauthenticatedContext().firestore()
      const bobDb = testEnv.authenticatedContext('bob').firestore()
      const aliceDb = testEnv.authenticatedContext('alice').firestore()

      await assertSucceeds(getDoc(doc(anonDb, 'notes', 'public-alice')))
      await assertFails(getDoc(doc(anonDb, 'notes', 'private-alice')))

      await assertSucceeds(getDoc(doc(bobDb, 'notes', 'public-alice')))
      await assertFails(getDoc(doc(bobDb, 'notes', 'private-alice')))

      await assertSucceeds(getDoc(doc(aliceDb, 'notes', 'private-alice')))
    })
  })

  describe('notes create access', () => {
    it('allows signed-in users to create their own note with heartCount 0', async () => {
      const aliceDb = testEnv.authenticatedContext('alice').firestore()
      await assertSucceeds(setDoc(doc(aliceDb, 'notes', 'new-1'), validNote('alice')))
    })

    it('denies unauthenticated creates, impersonation, and pre-inflated heartCount', async () => {
      const anonDb = testEnv.unauthenticatedContext().firestore()
      const aliceDb = testEnv.authenticatedContext('alice').firestore()

      await assertFails(setDoc(doc(anonDb, 'notes', 'a1'), validNote('alice')))
      await assertFails(setDoc(doc(aliceDb, 'notes', 'a2'), validNote('bob')))
      await assertFails(setDoc(doc(aliceDb, 'notes', 'a3'), validNote('alice', { heartCount: 5 })))
      await assertFails(setDoc(doc(aliceDb, 'notes', 'a4'), validNote('alice', { title: '' })))
    })
  })

  describe('notes update and like access', () => {
    it('allows owner to edit content/title while preserving userId and heartCount', async () => {
      const aliceDb = testEnv.authenticatedContext('alice').firestore()
      await assertSucceeds(updateDoc(doc(aliceDb, 'notes', 'public-alice'), { title: 'Updated Title' }))
      // Cannot reassign ownership or arbitrarily inflate heartCount
      await assertFails(updateDoc(doc(aliceDb, 'notes', 'public-alice'), { userId: 'bob' }))
      await assertFails(updateDoc(doc(aliceDb, 'notes', 'public-alice'), { heartCount: 99 }))
    })

    it('allows atomic +1 heartCount increment on public notes only, blocking other edits', async () => {
      const anonDb = testEnv.unauthenticatedContext().firestore()
      const bobDb = testEnv.authenticatedContext('bob').firestore()

      await assertSucceeds(updateDoc(doc(anonDb, 'notes', 'public-alice'), { heartCount: increment(1) }))
      await assertSucceeds(updateDoc(doc(bobDb, 'notes', 'public-alice'), { heartCount: increment(1) }))

      // Disallowed: +5 jump, decrement, editing content alongside like, or liking private notes
      await assertFails(updateDoc(doc(bobDb, 'notes', 'public-alice'), { heartCount: increment(5) }))
      await assertFails(updateDoc(doc(bobDb, 'notes', 'public-alice'), { heartCount: increment(-1) }))
      await assertFails(
        updateDoc(doc(bobDb, 'notes', 'public-alice'), {
          heartCount: increment(1),
          title: 'Hacked',
        }),
      )
      await assertFails(updateDoc(doc(bobDb, 'notes', 'private-alice'), { heartCount: increment(1) }))
      await assertFails(updateDoc(doc(bobDb, 'notes', 'public-alice'), { content: '<p>Tampered</p>' }))
    })
  })

  describe('notes delete access', () => {
    it('allows only the owner to delete a note', async () => {
      const anonDb = testEnv.unauthenticatedContext().firestore()
      const bobDb = testEnv.authenticatedContext('bob').firestore()
      const aliceDb = testEnv.authenticatedContext('alice').firestore()

      await assertFails(deleteDoc(doc(anonDb, 'notes', 'public-alice')))
      await assertFails(deleteDoc(doc(bobDb, 'notes', 'public-alice')))
      await assertSucceeds(deleteDoc(doc(aliceDb, 'notes', 'public-alice')))
    })
  })

  describe('userProfiles and catch-all deny', () => {
    it('restricts userProfiles strictly to the owning user', async () => {
      const anonDb = testEnv.unauthenticatedContext().firestore()
      const bobDb = testEnv.authenticatedContext('bob').firestore()
      const aliceDb = testEnv.authenticatedContext('alice').firestore()

      await assertFails(getDoc(doc(anonDb, 'userProfiles', 'alice')))
      await assertFails(getDoc(doc(bobDb, 'userProfiles', 'alice')))
      await assertFails(updateDoc(doc(bobDb, 'userProfiles', 'alice'), { displayName: 'Evil' }))

      await assertSucceeds(getDoc(doc(aliceDb, 'userProfiles', 'alice')))
      await assertSucceeds(updateDoc(doc(aliceDb, 'userProfiles', 'alice'), { displayName: 'Alice W' }))
      await assertFails(updateDoc(doc(aliceDb, 'userProfiles', 'alice'), { userId: 'bob' }))
    })

    it('denies access to unspecified collections', async () => {
      const aliceDb = testEnv.authenticatedContext('alice').firestore()
      await assertFails(getDoc(doc(aliceDb, 'admin', 'secret')))
      await assertFails(setDoc(doc(aliceDb, 'admin', 'secret'), { ok: true }))
    })
  })
})
