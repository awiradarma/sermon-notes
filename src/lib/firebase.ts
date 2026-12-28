import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  terminate,
  clearIndexedDbPersistence,
} from "firebase/firestore";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || "demo-api-key",
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || "demo-auth-domain",
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || "demo-project-id",
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || "demo-storage",
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || "demo-sender",
  appId: import.meta.env.VITE_FIREBASE_APP_ID || "demo-app-id",
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

// Enable modern v10+ offline persistence with local cache and multi-tab support
export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({
    tabManager: persistentMultipleTabManager(),
  }),
});

export const AUTH_SYNC_CHANNEL = "sanctuary_auth_sync";

const signOutCleanupCallbacks = new Set<() => void>();

/**
 * Registers an in-memory cleanup callback to run on sign-out (e.g. clearing
 * session-only scripture caches without introducing circular imports).
 */
export function registerSignOutCleanup(callback: () => void): () => void {
  signOutCleanupCallbacks.add(callback);
  return () => {
    signOutCleanupCallbacks.delete(callback);
  };
}

function clearUserScopedLocalStorage(): void {
  if (typeof window === "undefined") return;
  try {
    const prefixes = [
      "sanctuary_display_name_",
      "sanctuary_advanced_views_",
      "sanctuary_editor_scripture_collapsed_",
      "sanctuary_known_preachers_",
      "sanctuary_known_tags_",
      "sanctuary_draft_",
      "sanctuary_active_new_draft_",
      "sanctuary_pending_writes_",
    ];
    for (let i = window.localStorage.length - 1; i >= 0; i--) {
      const key = window.localStorage.key(i);
      if (key && prefixes.some((p) => key.startsWith(p))) {
        window.localStorage.removeItem(key);
      }
    }
    window.sessionStorage.removeItem("sanctuary_pending_invite_uid");
  } catch {
    // Ignore storage errors
  }
}

/**
 * Signs out the current user, coordinates sibling tabs via BroadcastChannel,
 * clears user-scoped storage, and clears Firestore IndexedDB persistence
 * safely (handling multi-tab locks gracefully).
 */
export async function signOutAndClearLocalData(): Promise<void> {
  // 1. Notify other open tabs to release Firestore IndexedDB locks
  if (typeof window !== "undefined" && typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(AUTH_SYNC_CHANNEL);
      channel.postMessage({ type: "sign-out" });
      channel.close();
    } catch {
      // Ignore BroadcastChannel errors
    }
  }

  // 2. Sign out from Firebase Auth
  await auth.signOut();

  // 3. Clear user-scoped browser storage & in-memory session caches
  clearUserScopedLocalStorage();
  signOutCleanupCallbacks.forEach((cleanup) => {
    try {
      cleanup();
    } catch {
      // Never block sign-out on cache cleanup
    }
  });

  // 4. Clear Firestore IndexedDB persistence (safe in multi-tab & test environments)
  await resetFirestoreCachePreservingLocalData();
}

/**
 * Safely clears ONLY Firestore's local IndexedDB persistence cache without signing out
 * and without touching user localStorage drafts (`sanctuary_draft_*`) or queued writes
 * (`sanctuary_pending_writes_*`). Bounded so a wedged IndexedDB lock cannot hang forever.
 * Used as a user-confirmed last-resort recovery when IndexedDB's mutation queue is poisoned.
 */
export async function resetFirestoreCachePreservingLocalData(
  timeoutMs: number = 4_000,
): Promise<void> {
  const withTimeout = async (fn: () => Promise<unknown>): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        fn(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  };

  try {
    if (typeof terminate === "function" && typeof clearIndexedDbPersistence === "function" && db) {
      await withTimeout(() => terminate(db));
      await withTimeout(() => clearIndexedDbPersistence(db));
      return;
    }
  } catch {
    // Fall through to direct Firestore-only IDB database deletion if supported
  }

  try {
    if (typeof indexedDB !== "undefined" && typeof indexedDB.databases === "function") {
      const dbs = await indexedDB.databases();
      for (const info of dbs) {
        if (info.name && /^firestore\//i.test(info.name)) {
          indexedDB.deleteDatabase(info.name);
        }
      }
    }
  } catch {
    // Non-fatal in private/sandboxed browsers
  }
}
