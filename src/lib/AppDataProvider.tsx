import { useEffect, useMemo, useState } from 'react';
import { AppDataContext } from './appDataContext';
import * as hooks from './hooks';
import { DEFAULT_PLAN_ID } from './readingPlan';
import { initNetworkController } from './networkStatus';
import { initLongTaskObserver, recordTrace } from './perfTrace';

interface AppDataProviderProps {
  initialSermonCaptureActive?: boolean;
  children: React.ReactNode;
}

function LiveAppDataProvider({
  initialSermonCaptureActive = false,
  children,
}: AppDataProviderProps) {
  const [sermonCaptureActive, setSermonCaptureActive] = useState(initialSermonCaptureActive);

  useEffect(() => {
    recordTrace('app.start', { meta: { sermonCapture: initialSermonCaptureActive } });
    initLongTaskObserver();
    initNetworkController();
  }, [initialSermonCaptureActive]);

  // Quiet sermon-capture mode: pause profile and plan-progress listeners while the editor is open
  const profile = hooks.useUserProfileSubscription({ paused: sermonCaptureActive });
  const planProgress = hooks.usePlanProgressSubscription(DEFAULT_PLAN_ID, {
    paused: sermonCaptureActive,
  });

  const cachedProfileMetadata = useMemo(
    () => ({
      knownPreachers: profile.knownPreachers,
      knownTags: profile.knownTags,
    }),
    [profile.knownPreachers, profile.knownTags],
  );

  // Single shared notes subscription for the entire app (shared by App, EditorView, LibraryView, PlanView, etc.)
  const notes = hooks.useNotesSubscription({ cachedProfile: cachedProfileMetadata });

  const value = useMemo(
    () => ({
      notes,
      profile,
      planProgress,
      sermonCaptureActive,
      setSermonCaptureActive,
    }),
    [notes, profile, planProgress, sermonCaptureActive],
  );

  return <AppDataContext.Provider value={value}>{children}</AppDataContext.Provider>;
}

function hasLiveSubscriptionHooks(): boolean {
  return (
    Object.prototype.hasOwnProperty.call(hooks, 'useNotesSubscription') &&
    typeof hooks.useNotesSubscription === 'function'
  );
}

/**
 * Provides a single shared Firestore notes subscription plus quiet-mode-aware
 * profile and plan-progress subscriptions. Falls back transparently when hooks
 * are mocked in unit tests.
 */
export function AppDataProvider(props: AppDataProviderProps) {
  if (!hasLiveSubscriptionHooks()) {
    return <>{props.children}</>;
  }
  return <LiveAppDataProvider {...props} />;
}
