import { useState, useEffect, useCallback, useMemo, useRef, useContext } from 'react';
import { AppShell } from './components/layout/AppShell';
import { EmailVerificationBanner } from './components/common/EmailVerificationBanner';
import { PwaUpdateBanner } from './components/common/PwaUpdateBanner';
import { AuthProvider, useAuth } from './components/auth/AuthProvider';
import { LoginScreen } from './components/auth/LoginScreen';
import { LibraryView } from './components/library/LibraryView';
import { NoteReadView } from './components/library/NoteReadView';
import { InsightsView } from './components/library/InsightsView';
import { EditorView, type PlanReflectionPrefill } from './components/editor/EditorView';
import { CommunityFeed } from './components/community/CommunityFeed';
import { GraphView } from './components/graph/GraphView';
import { PlanView } from './components/plan/PlanView';
import { SettingsView } from './components/settings/SettingsView';
import { MoreView } from './components/more/MoreView';
import { useNotes, usePlanProgress, useUserProfile } from './lib/hooks';
import { AppDataProvider } from './lib/AppDataProvider';
import { AppDataContext } from './lib/appDataContext';
import { isOnline } from './lib/networkStatus';
import { markNoteOpenTap } from './lib/perfTrace';
import {
  DEFAULT_PLAN_ID,
  PLAN_SERIES_TITLE,
  PLAN_TAG,
  findPlanDayNote,
  findSafeDuplicatePlanNoteIds,
  formatDayTag,
  formatLocalIsoDate,
  getDateForDay,
  getDayForDate,
  getReadingPlan,
} from './lib/readingPlan';
import { parseDeepLink, getPathForTab } from './lib/routes';
import {
  clearBiblePassageCache,
  getPreferredBibleVersion,
  normalizeBibleVersion,
} from './lib/bibleApi';

function pushUrl(target: string) {
  if (`${window.location.pathname}${window.location.search}` !== target) {
    window.history.pushState(null, '', target);
  }
}

function AppContent() {
  const { user } = useAuth();
  const appData = useContext(AppDataContext);
  const { advancedViews } = useUserProfile();
  const { notes, removeNote } = useNotes();
  const plan = useMemo(() => getReadingPlan(DEFAULT_PLAN_ID), []);
  const { startDate } = usePlanProgress(plan.planId);
  const cleanedDuplicateIdsRef = useRef<Set<string>>(new Set());

  // Safely clean up any blank/identical duplicate reading-plan day reflections (keeps edited note)
  useEffect(() => {
    if (!user || !removeNote || notes.length < 2 || !isOnline()) return;
    const dupIds = findSafeDuplicatePlanNoteIds(notes).filter(
      (id) => !cleanedDuplicateIdsRef.current.has(id),
    );
    if (dupIds.length === 0) return;

    for (const id of dupIds) {
      cleanedDuplicateIdsRef.current.add(id);
      removeNote(id).catch(console.error);
    }
  }, [user, notes, removeNote]);

  const initialLink = parseDeepLink(window.location.pathname, window.location.search);

  const [activeTab, setActiveTab] = useState<string>(
    () => initialLink.tab || (user ? 'plan' : 'community'),
  );

  // Quiet sermon-capture mode: pause non-essential listeners whenever the editor is active
  const setSermonCaptureActive = appData?.setSermonCaptureActive;
  useEffect(() => {
    setSermonCaptureActive?.(activeTab === 'write');
  }, [activeTab, setSermonCaptureActive]);
  const [deepLinkDateIso, setDeepLinkDateIso] = useState<string | null>(initialLink.planDateIso);
  const [deepLinkDay, setDeepLinkDay] = useState<number | null>(initialLink.planDay);
  const [graphDatasetId, setGraphDatasetId] = useState<string | null>(initialLink.graphDatasetId);
  const [graphNodeId, setGraphNodeId] = useState<string | null>(initialLink.graphNodeId);
  const [viewingNoteId, setViewingNoteId] = useState<string | null>(initialLink.viewingNoteId);

  const [editingNoteId, setEditingNoteId] = useState<string | undefined>(
    initialLink.editingNoteId || undefined,
  );
  const [editorSessionKey, setEditorSessionKey] = useState(0);
  const [isEditorFocusMode, setIsEditorFocusMode] = useState(false);
  const [isEditorDirty, setIsEditorDirty] = useState(false);
  const [planPrefill, setPlanPrefill] = useState<PlanReflectionPrefill | undefined>();
  const [returnTabAfterSave, setReturnTabAfterSave] = useState<string>('home');
  const [returnTabAfterRead, setReturnTabAfterRead] = useState<string>('home');
  const [preferredBibleId, setPreferredBibleId] = useState(
    () => getPreferredBibleVersion(),
  );

  // Build today's reading-plan reflection prefill for the [+] New two-choice composer
  const todayReflectionPrefill = useMemo<PlanReflectionPrefill>(() => {
    const todayIso = formatLocalIsoDate();
    const { day } = getDayForDate(plan, todayIso, startDate);
    const dayEntry = plan.days[day - 1] || plan.days[0];
    const dateIso = getDateForDay(day, startDate);
    const readingsLabels = dayEntry.readings.map((r) => r.label);
    const titleSuffix =
      readingsLabels.length > 0
        ? readingsLabels.join(' · ')
        : dayEntry.label || 'Catch-up / Rest';
    const bookTags = Array.from(
      new Set(dayEntry.readings.map((r) => r.book.toLowerCase().replace(/\s+/g, ''))),
    );
    return {
      planId: plan.planId,
      planDay: day,
      title: `Day ${day} — ${titleSuffix}`,
      sermonDate: dateIso,
      seriesTitle: PLAN_SERIES_TITLE,
      verses: readingsLabels,
      tags: [PLAN_TAG, formatDayTag(day), ...bookTags],
    };
  }, [plan, startDate]);

  // Clear client scripture cache on account sign-out / switch
  const prevUserUidRef = useRef<string | null>(user?.uid ?? null);
  useEffect(() => {
    const nextUid = user?.uid ?? null;
    if (!nextUid || (prevUserUidRef.current && prevUserUidRef.current !== nextUid)) {
      clearBiblePassageCache();
    }
    prevUserUidRef.current = nextUid;
  }, [user]);

  // Listen to browser back/forward for all real URLs & deep links
  useEffect(() => {
    const onPopState = () => {
      const parsed = parseDeepLink(window.location.pathname, window.location.search);
      const nextTab = parsed.tab || (user ? 'plan' : 'community');
      setActiveTab(nextTab);
      setDeepLinkDateIso(parsed.planDateIso);
      setDeepLinkDay(parsed.planDay);
      setGraphDatasetId(parsed.graphDatasetId);
      setGraphNodeId(parsed.graphNodeId);
      setViewingNoteId(parsed.viewingNoteId);
      setEditingNoteId(parsed.editingNoteId || undefined);
      if (nextTab === 'write') {
        setEditorSessionKey((k) => k + 1);
      } else {
        setPlanPrefill(undefined);
        setIsEditorFocusMode(false);
        setIsEditorDirty(false);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [user]);

  const handleSaveBiblePrefs = (val: string) => {
    const normalized = normalizeBibleVersion(val);
    localStorage.setItem('preferredBibleId', normalized);
    clearBiblePassageCache();
    setPreferredBibleId(normalized);
  };

  const handleOpenNoteRead = (noteId: string, returnTab: string = 'home') => {
    markNoteOpenTap('read');
    setReturnTabAfterRead(returnTab);
    setViewingNoteId(noteId);
    setEditingNoteId(undefined);
    setPlanPrefill(undefined);
    setActiveTab('home');
    pushUrl(`/notes/${encodeURIComponent(noteId)}`);
  };

  const handleCloseNoteRead = () => {
    setViewingNoteId(null);
    setActiveTab(returnTabAfterRead);
    pushUrl(getPathForTab(returnTabAfterRead));
  };

  const handleEditNote = (noteId: string, returnTab: string = 'home') => {
    markNoteOpenTap('edit');
    setPlanPrefill(undefined);
    setViewingNoteId(null);
    setEditingNoteId(noteId);
    setEditorSessionKey((k) => k + 1);
    setIsEditorFocusMode(false);
    setIsEditorDirty(false);
    setReturnTabAfterSave(returnTab);
    setActiveTab('write');
    pushUrl(`/notes/${encodeURIComponent(noteId)}/edit`);
  };

  const handleWritePlanReflection = (prefill: PlanReflectionPrefill) => {
    const existing = findPlanDayNote(notes, prefill.planId, prefill.planDay);
    if (existing?.docId) {
      handleEditNote(existing.docId, 'plan');
      return;
    }
    setViewingNoteId(null);
    setEditingNoteId(undefined);
    setPlanPrefill(prefill);
    setEditorSessionKey((k) => k + 1);
    setIsEditorFocusMode(false);
    setIsEditorDirty(false);
    setReturnTabAfterSave('plan');
    setActiveTab('write');
    pushUrl('/notes/new');
  };

  const handleNewNote = () => {
    markNoteOpenTap('new');
    setViewingNoteId(null);
    setEditingNoteId(undefined);
    setPlanPrefill(undefined);
    setEditorSessionKey((k) => k + 1);
    setIsEditorFocusMode(false);
    setIsEditorDirty(false);
    setReturnTabAfterSave(activeTab === 'write' ? 'home' : activeTab);
    setActiveTab('write');
    pushUrl('/notes/new');
  };

  const handleTabChange = (tab: string) => {
    if (tab === 'write') {
      handleNewNote();
      return;
    }
    setViewingNoteId(null);
    setEditingNoteId(undefined);
    setPlanPrefill(undefined);
    setIsEditorFocusMode(false);
    setIsEditorDirty(false);
    setActiveTab(tab);
    pushUrl(getPathForTab(tab));
  };

  const handleExploreDataset = (datasetId: string, nodeId?: string) => {
    setViewingNoteId(null);
    setGraphDatasetId(datasetId);
    setGraphNodeId(nodeId || null);
    setActiveTab('graph');
    const params = new URLSearchParams();
    params.set('dataset', datasetId);
    if (nodeId) params.set('node', nodeId);
    pushUrl(`/graph?${params.toString()}`);
  };

  const handleExploreCanon = () => {
    setViewingNoteId(null);
    setGraphDatasetId(null);
    setGraphNodeId(null);
    setActiveTab('graph');
    pushUrl('/graph');
  };

  const handleGraphDatasetChange = useCallback(
    (datasetId: string | null, nodeId?: string | null) => {
      if (activeTab !== 'graph') return;
      const params = new URLSearchParams();
      if (datasetId) params.set('dataset', datasetId);
      if (datasetId && nodeId) params.set('node', nodeId);
      const qs = params.toString();
      const target = qs ? `/graph?${qs}` : '/graph';
      if (`${window.location.pathname}${window.location.search}` !== target) {
        window.history.replaceState(null, '', target);
      }
    },
    [activeTab],
  );

  const handlePlanDateChange = useCallback(
    (dateIso: string) => {
      if (activeTab !== 'plan') return;
      const targetPath = `/plan/${dateIso}`;
      if (window.location.pathname !== targetPath) {
        window.history.replaceState(null, '', targetPath);
      }
    },
    [activeTab],
  );

  const requireAuth = (component: React.ReactNode) => {
    return user ? component : <LoginScreen />;
  };

  const hideGlobalChrome = activeTab === 'write' && isEditorFocusMode;
  const deferPwaUpdateBanner = activeTab === 'write' || isEditorDirty;

  return (
    <AppShell
      activeTab={activeTab}
      setActiveTab={handleTabChange}
      advancedViews={advancedViews}
      hideHeader={hideGlobalChrome}
    >
      {!hideGlobalChrome && <PwaUpdateBanner defer={deferPwaUpdateBanner} />}
      {!hideGlobalChrome && <EmailVerificationBanner />}
      {activeTab === 'plan' && (
        <PlanView
          initialDateIso={deepLinkDateIso}
          initialDay={deepLinkDay}
          preferredBibleId={preferredBibleId}
          onDateChange={handlePlanDateChange}
          onWriteReflection={handleWritePlanReflection}
          onEditNote={(noteId) => handleEditNote(noteId, 'plan')}
          onOpenNote={(noteId) => handleOpenNoteRead(noteId, 'plan')}
          onRequestSignIn={() => handleTabChange('home')}
          onExploreDataset={handleExploreDataset}
        />
      )}

      {activeTab === 'home' &&
        requireAuth(
          viewingNoteId ? (
            <NoteReadView
              noteId={viewingNoteId}
              preferredBibleId={preferredBibleId}
              onBack={handleCloseNoteRead}
              onEdit={(id) => handleEditNote(id, returnTabAfterRead)}
            />
          ) : (
            <LibraryView
              advancedViews={advancedViews}
              onOpenNote={(id) => handleOpenNoteRead(id, 'home')}
              onEditNote={(id) => handleEditNote(id, 'home')}
            />
          ),
        )}

      {activeTab === 'insights' &&
        requireAuth(
          <InsightsView
            onExploreCanon={handleExploreCanon}
            onGoToToday={() => handleTabChange('plan')}
          />,
        )}

      {activeTab === 'graph' && (
        <GraphView
          publicMode={!user}
          advancedViews={advancedViews}
          initialDatasetId={graphDatasetId}
          initialNodeId={graphNodeId}
          onDatasetChange={handleGraphDatasetChange}
          onNodeClick={user ? (noteId) => handleOpenNoteRead(noteId, 'graph') : undefined}
        />
      )}

      {activeTab === 'community' && (
        <CommunityFeed
          onGoToToday={() => handleTabChange('plan')}
          onRequestSignIn={() => handleTabChange('home')}
        />
      )}

      {activeTab === 'more' && (
        <MoreView advancedViews={advancedViews} onNavigate={handleTabChange} />
      )}

      {activeTab === 'write' &&
        requireAuth(
          <EditorView
            key={editorSessionKey}
            existingNoteId={editingNoteId}
            preferredBibleId={preferredBibleId}
            planPrefill={planPrefill}
            todayReflectionPrefill={todayReflectionPrefill}
            onFocusModeChange={setIsEditorFocusMode}
            onDirtyChange={setIsEditorDirty}
            onNoteCreated={(id) => setEditingNoteId(id)}
            onCancel={() => {
              const targetTab = returnTabAfterSave;
              const prevId = editingNoteId;
              setEditingNoteId(undefined);
              setPlanPrefill(undefined);
              setIsEditorFocusMode(false);
              setIsEditorDirty(false);
              if (prevId && targetTab === 'home') {
                setViewingNoteId(prevId);
                setActiveTab('home');
                pushUrl(`/notes/${encodeURIComponent(prevId)}`);
              } else {
                setActiveTab(targetTab);
                pushUrl(getPathForTab(targetTab));
              }
            }}
            onSaved={() => {
              setEditingNoteId(undefined);
              setPlanPrefill(undefined);
              setIsEditorFocusMode(false);
              setIsEditorDirty(false);
              setViewingNoteId(null);
              setActiveTab(returnTabAfterSave);
              pushUrl(getPathForTab(returnTabAfterSave));
            }}
          />,
        )}

      {activeTab === 'settings' &&
        requireAuth(
          <SettingsView
            preferredBibleId={preferredBibleId}
            onSaveBiblePrefs={handleSaveBiblePrefs}
          />,
        )}
    </AppShell>
  );
}

function App() {
  const initialIsWrite =
    typeof window !== 'undefined' &&
    parseDeepLink(window.location.pathname, window.location.search).tab === 'write';
  return (
    <AuthProvider>
      <AppDataProvider initialSermonCaptureActive={initialIsWrite}>
        <AppContent />
      </AppDataProvider>
    </AuthProvider>
  );
}

export default App;
