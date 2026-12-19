import { useState, useEffect, useCallback } from 'react';
import { AppShell } from './components/layout/AppShell';
import { AuthProvider, useAuth } from './components/auth/AuthProvider';
import { LoginScreen } from './components/auth/LoginScreen';
import { LibraryView } from './components/library/LibraryView';
import { InsightsView } from './components/library/InsightsView';
import { EditorView, type PlanReflectionPrefill } from './components/editor/EditorView';
import { CommunityFeed } from './components/community/CommunityFeed';
import { GraphView } from './components/graph/GraphView';
import { PlanView } from './components/plan/PlanView';
import { SettingsView } from './components/settings/SettingsView';

interface ParsedDeepLink {
  tab: string | null;
  planDateIso: string | null;
  planDay: number | null;
  graphDatasetId: string | null;
  graphNodeId: string | null;
}

function parseDeepLink(pathname: string, search: string): ParsedDeepLink {
  const params = new URLSearchParams(search);
  const planDateMatch = pathname.match(/^\/plan\/(\d{4}-\d{2}-\d{2})\/?$/);
  if (planDateMatch) {
    return {
      tab: 'plan',
      planDateIso: planDateMatch[1],
      planDay: null,
      graphDatasetId: null,
      graphNodeId: null,
    };
  }

  if (pathname === '/plan' || pathname === '/plan/') {
    const dayParam = Number(params.get('day'));
    return {
      tab: 'plan',
      planDateIso: null,
      planDay: Number.isInteger(dayParam) && dayParam >= 1 ? dayParam : null,
      graphDatasetId: null,
      graphNodeId: null,
    };
  }

  if (pathname === '/graph' || pathname === '/graph/') {
    return {
      tab: 'graph',
      planDateIso: null,
      planDay: null,
      graphDatasetId: params.get('dataset'),
      graphNodeId: params.get('node'),
    };
  }

  return { tab: null, planDateIso: null, planDay: null, graphDatasetId: null, graphNodeId: null };
}

function AppContent() {
  const { user } = useAuth();
  const initialLink = parseDeepLink(window.location.pathname, window.location.search);

  const [activeTab, setActiveTab] = useState<string>(
    () => initialLink.tab || (user ? 'plan' : 'community'),
  );
  const [deepLinkDateIso, setDeepLinkDateIso] = useState<string | null>(initialLink.planDateIso);
  const [deepLinkDay, setDeepLinkDay] = useState<number | null>(initialLink.planDay);
  const [graphDatasetId, setGraphDatasetId] = useState<string | null>(initialLink.graphDatasetId);
  const [graphNodeId, setGraphNodeId] = useState<string | null>(initialLink.graphNodeId);

  const [editingNoteId, setEditingNoteId] = useState<string | undefined>();
  const [planPrefill, setPlanPrefill] = useState<PlanReflectionPrefill | undefined>();
  const [returnTabAfterSave, setReturnTabAfterSave] = useState<string>('home');
  const [preferredBibleId, setPreferredBibleId] = useState(
    () => localStorage.getItem('preferredBibleId') || '9879dbb7cfe39e4d-01',
  );

  // Listen to browser back/forward for deep links
  useEffect(() => {
    const onPopState = () => {
      const parsed = parseDeepLink(window.location.pathname, window.location.search);
      if (parsed.tab) {
        setActiveTab(parsed.tab);
        setDeepLinkDateIso(parsed.planDateIso);
        setDeepLinkDay(parsed.planDay);
        setGraphDatasetId(parsed.graphDatasetId);
        setGraphNodeId(parsed.graphNodeId);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const handleSaveBiblePrefs = (val: string) => {
    localStorage.setItem('preferredBibleId', val);
    setPreferredBibleId(val);
  };

  const handleEditNote = (noteId: string, returnTab: string = 'home') => {
    setPlanPrefill(undefined);
    setEditingNoteId(noteId);
    setReturnTabAfterSave(returnTab);
    setActiveTab('write');
  };

  const handleWritePlanReflection = (prefill: PlanReflectionPrefill) => {
    setEditingNoteId(undefined);
    setPlanPrefill(prefill);
    setReturnTabAfterSave('plan');
    setActiveTab('write');
  };

  const handleNewNote = () => {
    setEditingNoteId(undefined);
    setPlanPrefill(undefined);
    setReturnTabAfterSave('home');
    setActiveTab('write');
  };

  const handleTabChange = (tab: string) => {
    if (tab === 'write') {
      handleNewNote();
      return;
    }
    if (tab !== 'plan' && window.location.pathname.startsWith('/plan')) {
      window.history.replaceState(null, '', '/');
    }
    if (tab !== 'graph' && window.location.pathname.startsWith('/graph')) {
      window.history.replaceState(null, '', '/');
    }
    setActiveTab(tab);
  };

  const handleExploreDataset = (datasetId: string, nodeId?: string) => {
    setGraphDatasetId(datasetId);
    setGraphNodeId(nodeId || null);
    setActiveTab('graph');
  };

  const handleGraphDatasetChange = useCallback((datasetId: string | null, nodeId?: string | null) => {
    const params = new URLSearchParams();
    if (datasetId) params.set('dataset', datasetId);
    if (datasetId && nodeId) params.set('node', nodeId);
    const qs = params.toString();
    const target = qs ? `/graph?${qs}` : '/graph';
    if (`${window.location.pathname}${window.location.search}` !== target) {
      window.history.replaceState(null, '', target);
    }
  }, []);

  const handlePlanDateChange = useCallback((dateIso: string) => {
    const targetPath = `/plan/${dateIso}`;
    if (window.location.pathname !== targetPath) {
      window.history.replaceState(null, '', targetPath);
    }
  }, []);

  const requireAuth = (component: React.ReactNode) => {
    return user ? component : <LoginScreen />;
  };

  return (
    <AppShell activeTab={activeTab} setActiveTab={handleTabChange}>
      {activeTab === 'plan' && (
        <PlanView
          initialDateIso={deepLinkDateIso}
          initialDay={deepLinkDay}
          onDateChange={handlePlanDateChange}
          onWriteReflection={handleWritePlanReflection}
          onEditNote={(noteId) => handleEditNote(noteId, 'plan')}
          onRequestSignIn={() => setActiveTab('home')}
          onExploreDataset={handleExploreDataset}
        />
      )}
      {activeTab === 'home' && requireAuth(<LibraryView onEditNote={(id) => handleEditNote(id, 'home')} />)}
      {activeTab === 'insights' && requireAuth(<InsightsView />)}
      {activeTab === 'graph' && (
        <GraphView
          publicMode={!user}
          initialDatasetId={graphDatasetId}
          initialNodeId={graphNodeId}
          onDatasetChange={handleGraphDatasetChange}
          onNodeClick={user ? (noteId) => handleEditNote(noteId, 'graph') : undefined}
        />
      )}
      {activeTab === 'community' && <CommunityFeed />}
      {activeTab === 'write' &&
        requireAuth(
          <EditorView
            key={editingNoteId || (planPrefill ? `plan-${planPrefill.planDay}` : 'new')}
            existingNoteId={editingNoteId}
            planPrefill={planPrefill}
            onNoteCreated={(id) => setEditingNoteId(id)}
            onSaved={() => {
              setEditingNoteId(undefined);
              setPlanPrefill(undefined);
              setActiveTab(returnTabAfterSave);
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
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}

export default App;
