import { describe, it, beforeAll, afterAll, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing'
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  setDoc,
  updateDoc,
  deleteDoc,
  increment,
} from 'firebase/firestore'

const PROJECT_ID = 'demo-sermon-notes'
const RULES_PATH = resolve(process.cwd(), 'firestore.rules')
const SAMPLE_HASH = 'a'.repeat(64)
const INACTIVE_HASH = 'b'.repeat(64)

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

const verifiedCtx = (uid: string) =>
  testEnv.authenticatedContext(uid, { email: `${uid}@church.org`, email_verified: true })

const unverifiedCtx = (uid: string) =>
  testEnv.authenticatedContext(uid, { email: `${uid}@church.org`, email_verified: false })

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
    await setDoc(doc(db, 'notes', 'private-bob'), validNote('bob', { isPublic: false, heartCount: 0 }))
    await setDoc(doc(db, 'notes', 'private-charlie'), validNote('charlie', { isPublic: false, heartCount: 0 }))

    // alice: grandfathered pre-gate profile (no inviteVerified field)
    await setDoc(doc(db, 'userProfiles', 'alice'), {
      userId: 'alice',
      displayName: 'Alice',
      knownPreachers: [],
      knownTags: [],
      themePreference: 'auto',
    })
    // bob: new invite-verified member (tests unverified email + inviteVerified=true)
    await setDoc(doc(db, 'userProfiles', 'bob'), {
      userId: 'bob',
      displayName: 'Bob',
      knownPreachers: [],
      knownTags: [],
      themePreference: 'auto',
      inviteVerified: true,
      inviteCodeHash: SAMPLE_HASH,
    })
    // dave: profile explicitly marked inviteVerified=false
    await setDoc(doc(db, 'userProfiles', 'dave'), {
      userId: 'dave',
      displayName: 'Dave',
      knownPreachers: [],
      knownTags: [],
      themePreference: 'auto',
      inviteVerified: false,
    })
    // charlie: non-invite / orphan user (no userProfiles doc)

    await setDoc(doc(db, 'inviteCodes', SAMPLE_HASH), { active: true, label: 'Church 2027' })
    await setDoc(doc(db, 'inviteCodes', INACTIVE_HASH), { active: false, label: 'Rotated Old Code' })
  })
})

afterAll(async () => {
  await testEnv.cleanup()
})

describe('firestore.rules', () => {
  describe('notes read access (Community invite-member only)', () => {
    it('denies unauthenticated and non-invite reads on public notes', async () => {
      const anonDb = testEnv.unauthenticatedContext().firestore()
      const charlieDb = verifiedCtx('charlie').firestore()
      const daveDb = verifiedCtx('dave').firestore()

      await assertFails(getDoc(doc(anonDb, 'notes', 'public-alice')))
      await assertFails(getDoc(doc(anonDb, 'notes', 'private-alice')))
      await assertFails(
        getDocs(query(collection(anonDb, 'notes'), where('isPublic', '==', true))),
      )
      // Non-invite user (no profile) and inviteVerified=false cannot read Community
      await assertFails(getDoc(doc(charlieDb, 'notes', 'public-alice')))
      await assertFails(getDoc(doc(daveDb, 'notes', 'public-alice')))
    })

    it('allows grandfathered and unverified invite-verified users to read public notes, and only owners to read private notes', async () => {
      const unverifiedBobDb = unverifiedCtx('bob').firestore()
      const aliceDb = verifiedCtx('alice').firestore()

      await assertSucceeds(getDoc(doc(unverifiedBobDb, 'notes', 'public-alice')))
      await assertFails(getDoc(doc(unverifiedBobDb, 'notes', 'private-alice')))
      await assertSucceeds(getDoc(doc(aliceDb, 'notes', 'private-alice')))
    })
  })

  describe('notes create & publish access (invite-verified gate, no email_verified gate)', () => {
    it('allows unverified invite-verified user to publish/share public notes, while denying non-invite users', async () => {
      const unverifiedBobDb = unverifiedCtx('bob').firestore()
      const charlieDb = verifiedCtx('charlie').firestore()
      const daveDb = verifiedCtx('dave').firestore()

      // Unverified email + inviteVerified=true CAN publish public notes & share private -> public
      await assertSucceeds(
        setDoc(doc(unverifiedBobDb, 'notes', 'pub-bob'), validNote('bob', { isPublic: true })),
      )
      await assertSucceeds(
        updateDoc(doc(unverifiedBobDb, 'notes', 'private-bob'), { isPublic: true }),
      )

      // Non-invite users (no profile doc or inviteVerified=false) CANNOT publish/share even if email_verified=true
      await assertFails(
        setDoc(doc(charlieDb, 'notes', 'pub-charlie'), validNote('charlie', { isPublic: true })),
      )
      await assertFails(
        updateDoc(doc(charlieDb, 'notes', 'private-charlie'), { isPublic: true }),
      )
      await assertFails(
        setDoc(doc(daveDb, 'notes', 'pub-dave'), validNote('dave', { isPublic: true })),
      )

      // Grandfathered pre-gate account (alice) can publish even with unverified email
      const unverifiedAliceDb = unverifiedCtx('alice').firestore()
      await assertSucceeds(
        setDoc(doc(unverifiedAliceDb, 'notes', 'pub-alice-2'), validNote('alice', { isPublic: true })),
      )
    })

    it('denies unauthenticated creates, impersonation, pre-inflated heartCount, unknown keys, and oversized fields', async () => {
      const anonDb = testEnv.unauthenticatedContext().firestore()
      const aliceDb = verifiedCtx('alice').firestore()

      await assertFails(setDoc(doc(anonDb, 'notes', 'a1'), validNote('alice')))
      await assertFails(setDoc(doc(aliceDb, 'notes', 'a2'), validNote('bob')))
      await assertFails(setDoc(doc(aliceDb, 'notes', 'a3'), validNote('alice', { heartCount: 5 })))
      await assertFails(setDoc(doc(aliceDb, 'notes', 'a4'), validNote('alice', { title: '' })))

      // Field limits & hasOnly keys
      await assertFails(
        setDoc(doc(aliceDb, 'notes', 'long-title'), validNote('alice', { title: 'x'.repeat(301) })),
      )
      await assertFails(
        setDoc(
          doc(aliceDb, 'notes', 'long-content'),
          validNote('alice', { content: 'a'.repeat(200001) }),
        ),
      )
      await assertFails(
        setDoc(
          doc(aliceDb, 'notes', 'many-verses'),
          validNote('alice', { verses: Array.from({ length: 101 }, (_, i) => `Genesis ${i}`) }),
        ),
      )
      await assertFails(
        setDoc(
          doc(aliceDb, 'notes', 'many-tags'),
          validNote('alice', { tags: Array.from({ length: 31 }, (_, i) => `t${i}`) }),
        ),
      )
      await assertFails(
        setDoc(
          doc(aliceDb, 'notes', 'many-images'),
          validNote('alice', { imageUrls: Array.from({ length: 11 }, (_, i) => `https://img/${i}`) }),
        ),
      )
      await assertFails(
        setDoc(
          doc(aliceDb, 'notes', 'long-preacher'),
          validNote('alice', { preacher: 'P'.repeat(151) }),
        ),
      )
      await assertFails(
        setDoc(
          doc(aliceDb, 'notes', 'long-scripture'),
          validNote('alice', { scriptureContent: 's'.repeat(100001) }),
        ),
      )
      await assertFails(
        setDoc(
          doc(aliceDb, 'notes', 'extra-key'),
          validNote('alice', { evilAdminFlag: true }),
        ),
      )
    })
  })

  describe('notes update and heart access', () => {
    it('allows owner edits while preserving userId and heartCount', async () => {
      const aliceDb = verifiedCtx('alice').firestore()

      await assertSucceeds(updateDoc(doc(aliceDb, 'notes', 'public-alice'), { title: 'Updated Title' }))
      await assertFails(updateDoc(doc(aliceDb, 'notes', 'public-alice'), { userId: 'bob' }))
      await assertFails(updateDoc(doc(aliceDb, 'notes', 'public-alice'), { heartCount: 99 }))
    })

    it('allows unverified invite-verified user to heart public notes, while denying anon and non-invite users', async () => {
      const anonDb = testEnv.unauthenticatedContext().firestore()
      const unverifiedBobDb = unverifiedCtx('bob').firestore()
      const charlieDb = verifiedCtx('charlie').firestore()
      const daveDb = verifiedCtx('dave').firestore()

      // Unauthenticated and non-invite heart increments are denied
      await assertFails(updateDoc(doc(anonDb, 'notes', 'public-alice'), { heartCount: increment(1) }))
      await assertFails(updateDoc(doc(charlieDb, 'notes', 'public-alice'), { heartCount: increment(1) }))
      await assertFails(updateDoc(doc(daveDb, 'notes', 'public-alice'), { heartCount: increment(1) }))

      // Unverified email + invite-verified user CAN heart
      await assertSucceeds(updateDoc(doc(unverifiedBobDb, 'notes', 'public-alice'), { heartCount: increment(1) }))

      // Disallowed: +5 jump, decrement, editing content alongside like, or liking private notes
      await assertFails(updateDoc(doc(unverifiedBobDb, 'notes', 'public-alice'), { heartCount: increment(5) }))
      await assertFails(updateDoc(doc(unverifiedBobDb, 'notes', 'public-alice'), { heartCount: increment(-1) }))
      await assertFails(
        updateDoc(doc(unverifiedBobDb, 'notes', 'public-alice'), {
          heartCount: increment(1),
          title: 'Hacked',
        }),
      )
      await assertFails(updateDoc(doc(unverifiedBobDb, 'notes', 'private-alice'), { heartCount: increment(1) }))
      await assertFails(updateDoc(doc(unverifiedBobDb, 'notes', 'public-alice'), { content: '<p>Tampered</p>' }))
    })
  })

  describe('notes delete access', () => {
    it('allows only the owner to delete a note', async () => {
      const anonDb = testEnv.unauthenticatedContext().firestore()
      const bobDb = verifiedCtx('bob').firestore()
      const aliceDb = verifiedCtx('alice').firestore()

      await assertFails(deleteDoc(doc(anonDb, 'notes', 'public-alice')))
      await assertFails(deleteDoc(doc(bobDb, 'notes', 'public-alice')))
      await assertSucceeds(deleteDoc(doc(aliceDb, 'notes', 'public-alice')))
    })
  })

  describe('userProfiles caps, inviteVerified anti-forgery, inviteCodes, and catch-all deny', () => {
    it('restricts userProfiles strictly to owner and enforces schema/size caps', async () => {
      const anonDb = testEnv.unauthenticatedContext().firestore()
      const bobDb = verifiedCtx('bob').firestore()
      const aliceDb = verifiedCtx('alice').firestore()

      await assertFails(getDoc(doc(anonDb, 'userProfiles', 'alice')))
      await assertFails(getDoc(doc(bobDb, 'userProfiles', 'alice')))
      await assertFails(updateDoc(doc(bobDb, 'userProfiles', 'alice'), { displayName: 'Evil' }))

      await assertSucceeds(getDoc(doc(aliceDb, 'userProfiles', 'alice')))
      await assertSucceeds(updateDoc(doc(aliceDb, 'userProfiles', 'alice'), { displayName: 'Alice W' }))
      await assertFails(updateDoc(doc(aliceDb, 'userProfiles', 'alice'), { userId: 'bob' }))
      await assertFails(
        updateDoc(doc(aliceDb, 'userProfiles', 'alice'), { displayName: 'A'.repeat(101) }),
      )
      await assertFails(
        updateDoc(doc(aliceDb, 'userProfiles', 'alice'), {
          knownTags: Array.from({ length: 201 }, (_, i) => `t${i}`),
        }),
      )
      await assertFails(
        updateDoc(doc(aliceDb, 'userProfiles', 'alice'), { themePreference: 'neon' }),
      )
      await assertFails(
        updateDoc(doc(aliceDb, 'userProfiles', 'alice'), { unauthorizedField: true }),
      )
    })

    it('prevents non-invite clients from creating a profile or forging inviteVerified=true without active inviteCodeHash', async () => {
      const charlieDb = verifiedCtx('charlie').firestore()
      const daveDb = verifiedCtx('dave').firestore()

      // Forgery 1: creating profile without inviteVerified / inviteCodeHash
      await assertFails(
        setDoc(doc(charlieDb, 'userProfiles', 'charlie'), {
          userId: 'charlie',
          displayName: 'Charlie',
        }),
      )

      // Forgery 2: self-setting inviteVerified=true with no inviteCodeHash
      await assertFails(
        setDoc(doc(charlieDb, 'userProfiles', 'charlie'), {
          userId: 'charlie',
          displayName: 'Charlie',
          inviteVerified: true,
        }),
      )

      // Forgery 3: fake or rotated/inactive hash
      await assertFails(
        setDoc(doc(charlieDb, 'userProfiles', 'charlie'), {
          userId: 'charlie',
          displayName: 'Charlie',
          inviteVerified: true,
          inviteCodeHash: 'f'.repeat(64),
        }),
      )
      await assertFails(
        setDoc(doc(charlieDb, 'userProfiles', 'charlie'), {
          userId: 'charlie',
          displayName: 'Charlie',
          inviteVerified: true,
          inviteCodeHash: INACTIVE_HASH,
        }),
      )

      // Forgery 4: elevating inviteVerified=false -> true on update without active hash
      await assertFails(
        updateDoc(doc(daveDb, 'userProfiles', 'dave'), { inviteVerified: true }),
      )
      await assertFails(
        updateDoc(doc(daveDb, 'userProfiles', 'dave'), {
          inviteVerified: true,
          inviteCodeHash: INACTIVE_HASH,
        }),
      )

      // Legitimate: creating profile WITH active inviteCodeHash proof succeeds
      await assertSucceeds(
        setDoc(doc(charlieDb, 'userProfiles', 'charlie'), {
          userId: 'charlie',
          displayName: 'Charlie',
          knownPreachers: [],
          knownTags: [],
          themePreference: 'auto',
          inviteVerified: true,
          inviteCodeHash: SAMPLE_HASH,
        }),
      )

      // Subsequent normal profile updates by verified user continue to succeed
      await assertSucceeds(
        updateDoc(doc(charlieDb, 'userProfiles', 'charlie'), { displayName: 'Charlie S' }),
      )
    })

    it('allows exact 64-char hash get on inviteCodes, but denies listing or writing', async () => {
      const anonDb = testEnv.unauthenticatedContext().firestore()
      const aliceDb = verifiedCtx('alice').firestore()

      await assertSucceeds(getDoc(doc(anonDb, 'inviteCodes', SAMPLE_HASH)))
      await assertFails(getDoc(doc(anonDb, 'inviteCodes', 'short')))
      await assertFails(getDocs(collection(anonDb, 'inviteCodes')))
      await assertFails(getDocs(collection(aliceDb, 'inviteCodes')))
      await assertFails(setDoc(doc(aliceDb, 'inviteCodes', 'c'.repeat(64)), { active: true }))
    })

    it('denies access to unspecified collections', async () => {
      const aliceDb = verifiedCtx('alice').firestore()
      await assertFails(getDoc(doc(aliceDb, 'admin', 'secret')))
      await assertFails(setDoc(doc(aliceDb, 'admin', 'secret'), { ok: true }))
    })
  })

  describe('plan notes optional fields', () => {
    it('allows unverified invite-verified owner to create and like a public plan reflection note', async () => {
      const bobDb = unverifiedCtx('bob').firestore()
      const aliceDb = verifiedCtx('alice').firestore()

      await assertSucceeds(
        setDoc(
          doc(bobDb, 'notes', 'plan-day-1'),
          validNote('bob', {
            preacher: '',
            seriesTitle: 'Two-Year Reading Plan',
            isPublic: true,
            planId: 'two-year-volume-1',
            planDay: 1,
          }),
        ),
      )

      await assertSucceeds(
        updateDoc(doc(aliceDb, 'notes', 'plan-day-1'), { heartCount: increment(1) }),
      )
    })

    it('rejects invalid planId or planDay types', async () => {
      const aliceDb = verifiedCtx('alice').firestore()
      await assertFails(
        setDoc(doc(aliceDb, 'notes', 'bad-plan-id'), validNote('alice', { planId: '' })),
      )
      await assertFails(
        setDoc(doc(aliceDb, 'notes', 'bad-plan-day'), validNote('alice', { planDay: 0 })),
      )
      await assertFails(
        setDoc(doc(aliceDb, 'notes', 'bad-plan-day-str'), validNote('alice', { planDay: '1' })),
      )
    })
  })

  describe('planProgress owner-only access', () => {
    const validProgress = (userId: string, overrides: Record<string, unknown> = {}) => ({
      userId,
      planId: 'two-year-volume-1',
      startDate: '2027-01-01',
      completedDays: [1, 2, 3],
      updatedAt: new Date('2027-01-03T12:00:00Z'),
      ...overrides,
    })

    it('allows owner CRUD on their own planProgress doc', async () => {
      const aliceDb = unverifiedCtx('alice').firestore()
      const ref = doc(aliceDb, 'planProgress', 'alice_two-year-volume-1')

      await assertSucceeds(getDoc(ref))
      await assertSucceeds(setDoc(ref, validProgress('alice')))
      await assertSucceeds(getDoc(ref))
      await assertSucceeds(updateDoc(ref, { completedDays: [1, 2, 3, 4], startDate: '2027-01-02' }))
      await assertSucceeds(deleteDoc(ref))
    })

    it('denies non-owners and unauthenticated users from reading or modifying planProgress', async () => {
      const aliceDb = verifiedCtx('alice').firestore()
      const bobDb = verifiedCtx('bob').firestore()
      const anonDb = testEnv.unauthenticatedContext().firestore()
      const docId = 'alice_two-year-volume-1'

      await assertSucceeds(setDoc(doc(aliceDb, 'planProgress', docId), validProgress('alice')))

      await assertFails(getDoc(doc(anonDb, 'planProgress', docId)))
      await assertFails(getDoc(doc(bobDb, 'planProgress', docId)))
      await assertFails(updateDoc(doc(bobDb, 'planProgress', docId), { completedDays: [1] }))
      await assertFails(deleteDoc(doc(bobDb, 'planProgress', docId)))
      await assertFails(setDoc(doc(bobDb, 'planProgress', 'alice_other'), validProgress('alice', { planId: 'other' })))
    })

    it('validates planProgress shape and caps completedDays size at 731', async () => {
      const aliceDb = verifiedCtx('alice').firestore()
      const tooMany = Array.from({ length: 732 }, (_, i) => i + 1)

      await assertFails(
        setDoc(doc(aliceDb, 'planProgress', 'alice_two-year-volume-1'), validProgress('alice', { completedDays: tooMany })),
      )
      await assertFails(
        setDoc(doc(aliceDb, 'planProgress', 'alice_two-year-volume-1'), validProgress('alice', { startDate: 'bad' })),
      )
      await assertFails(
        setDoc(doc(aliceDb, 'planProgress', 'wrong-id'), validProgress('alice')),
      )
      await assertFails(
        setDoc(doc(aliceDb, 'planProgress', 'alice_two-year-volume-1'), validProgress('alice', { extra: 1 })),
      )
    })
  })
})
