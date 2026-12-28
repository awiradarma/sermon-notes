import { initializeApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  persistentSingleTabManager,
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

export function isStandalonePwa(): boolean {
  if (typeof navigator !== "undefined") {
    const nav = navigator as Navigator & { standalone?: boolean };
    if (nav.standalone === true) return true;
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    try {
      if (window.matchMedia("(display-mode: standalone)").matches) return true;
    } catch {
      // Ignore matchMedia errors
    }
  }
  return false;
}

// Standalone iOS/PWA windows own IndexedDB exclusively (avoiding stale multi-tab leader leases);
// regular desktop/mobile browser tabs keep multi-tab persistence.
export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({
    tabManager: isStandalonePwa()
      ? persistentSingleTabManager({ forceOwnership: true })
      : persistentMultipleTabManager(),
  }),
});

export const AUTH_SYNC_CHANNEL = "sanctuary_auth_sync";

function clearUserScopedLocalStorage(): void {
  if (typeof window === "undefined") return;
  try {
    const prefixes = [
      "sanctuary_display_name_",
      "sanctuary_advanced_views_",
      "sanctuary_editor_scripture_collapsed_",
      "sanctuary_offline_edits_v2_",
      "sanctuary_pending_note_edits_",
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

  // 3. Clear user-scoped browser storage
  clearUserScopedLocalStorage();

  // 4. Clear Firestore IndexedDB persistence (safe in multi-tab & test environments)
  try {
    if (typeof terminate === "function" && typeof clearIndexedDbPersistence === "function" && db) {
      await terminate(db);
      await clearIndexedDbPersistence(db);
    }
  } catch {
    // Multi-tab 'failed-precondition' or unavailable IndexedDB:
    // sibling tabs reload via BroadcastChannel; fallback direct IDB delete if supported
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
}
