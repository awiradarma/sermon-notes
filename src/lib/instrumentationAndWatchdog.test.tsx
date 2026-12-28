import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import {
  PERF_TRACE_CAPACITY,
  getPerfNow,
  getTraceEvents,
  recordSampledKeystroke,
  recordTrace,
  resetPerfTraceForTests,
} from './perfTrace';
import { buildSyncDiagnosticsText, resetWriteQueueForTests } from './writeQueue';
import { clearNoteBodySanitizeCache, sanitizeNoteBodyHtml } from './sanitize';
import { NOTE_READ_WATCHDOG_MS, NoteReadView } from '../components/library/NoteReadView';
import { EDITOR_WATCHDOG_MS, EditorView } from '../components/editor/EditorView';
import { TipTapEditor, type TipTapEditorHandle } from '../components/editor/TipTapEditor';
import type { Note } from './types';

const useAuthMock = vi.hoisted(() => vi.fn());
const useNotesMock = vi.hoisted(() => vi.fn());
const useUserProfileMock = vi.hoisted(() => vi.fn());

vi.mock('../components/auth/AuthProvider', () => ({ useAuth: useAuthMock }));
vi.mock('./hooks', () => ({
  useNotes: useNotesMock,
  useUserProfile: useUserProfileMock,
  resolveDisplayName: () => 'Andre',
}));
vi.mock('./bibleApi', async () => {
  const actual = await vi.importActual<typeof import('./bibleApi')>('./bibleApi');
  return {
    ...actual,
    fetchBibleText: vi.fn().mockResolvedValue(null),
    reportFums: vi.fn(),
  };
});

function buildAppleNotesHtml(targetBytes: number): string {
  const block = [
    '<h2>Main Point: Grace and Humility</h2>',
    '<h3>Practical Application</h3>',
    '<ul>',
    '<li><p><b>Judge not</b> with a harsh spirit, but examine your own heart in <i>Christ</i>.</p>',
    '<ul><li><p>Nested takeaway: <strong>mercy triumphs over judgment</strong> in community.</p>',
    '<ul><li><p>Deep bullet: pray before speaking hard truth in love.</p></li></ul>',
    '</li></ul>',
    '</li>',
    '</ul>',
  ].join('');
  const reps = Math.max(1, Math.ceil(targetBytes / block.length));
  return Array.from({ length: reps }, () => block).join('');
}

describe('v1.9.14 instrumentation, blank-screen watchdog, and paste/format timing budgets', () => {
  const origWidth = window.innerWidth;
  const origHeight = window.innerHeight;
  const origVV = window.visualViewport;

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    resetPerfTraceForTests();
    resetWriteQueueForTests();
    clearNoteBodySanitizeCache();

    useAuthMock.mockReturnValue({
      user: { uid: 'u1', email: 'andre@church.org', displayName: 'Andre' },
      loading: false,
    });
    useUserProfileMock.mockReturnValue({
      displayName: 'Andre',
      profile: { knownPreachers: [], knownTags: [] },
      knownPreachers: [],
      knownTags: [],
      defaultReflectionPublic: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: origWidth });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: origHeight });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: origVV });
    resetPerfTraceForTests();
    resetWriteQueueForTests();
  });

  it('bounds trace ring buffer to 100 events, samples fast keystrokes, and strips all content/titles/tokens from diagnostics', () => {
    for (let i = 0; i < PERF_TRACE_CAPACITY + 25; i++) {
      recordTrace('test.event', {
        durationMs: i * 0.5,
        meta: {
          idx: i,
          content: 'SECRET_NOTE_CONTENT',
          title: 'SECRET_NOTE_TITLE',
          scripture: 'SECRET_ESV_TEXT',
          token: 'SECRET_TOKEN',
          contentBytes: 1234,
        },
      });
    }

    const events = getTraceEvents();
    expect(events).toHaveLength(PERF_TRACE_CAPACITY);
    expect(events[0].meta?.idx).toBe(25);
    expect(events[PERF_TRACE_CAPACITY - 1].meta?.idx).toBe(124);
    expect(events[0].meta?.contentBytes).toBe(1234);

    // Sampled keystroke records every 10th fast keystroke + any slow >=16ms
    resetPerfTraceForTests();
    for (let i = 0; i < 20; i++) {
      recordSampledKeystroke(1.2);
    }
    recordSampledKeystroke(22.5);
    const ksEvents = getTraceEvents().filter((e) => e.name === 'editor.keystroke');
    expect(ksEvents).toHaveLength(3); // #10, #20, plus slow #21

    // Diagnostics output includes traces and ZERO forbidden fields
    const diagText = buildSyncDiagnosticsText('u1', '1.9.14');
    const parsed = JSON.parse(diagText);
    expect(parsed.traceCount).toBe(3);
    expect(parsed.traces).toHaveLength(3);
    expect(diagText).not.toContain('SECRET_NOTE_CONTENT');
    expect(diagText).not.toContain('SECRET_NOTE_TITLE');
    expect(diagText).not.toContain('SECRET_ESV_TEXT');
    expect(diagText).not.toContain('SECRET_TOKEN');
  });

  it('NoteReadView renders immediately when note is already available despite loading=true, and trips visible watchdog within 1.5s if note stays missing', () => {
    vi.useFakeTimers();
    const dec27: Note = {
      docId: 'dec27-judge',
      userId: 'u1',
      title: 'Judge Not?',
      preacher: 'Daniel Mollenkopf',
      sermonDate: new Date('2026-12-27T12:00:00Z'),
      seriesTitle: '',
      verses: ['Matthew 7:1-6'],
      tags: ['matthew'],
      imageUrls: [],
      content: '<p>Saved locally and ready right now</p>',
      isPublic: false,
      heartCount: 0,
      updatedAt: new Date('2026-12-27T13:00:00Z'),
    };

    // 1. Even if loading=true (Firestore snapshot pending), note in merged list paints immediately
    useNotesMock.mockReturnValue({ notes: [dec27], loading: true });
    const immediate = render(
      <NoteReadView noteId="dec27-judge" onBack={vi.fn()} onEdit={vi.fn()} />,
    );
    expect(screen.getByTestId('note-read-view')).toBeInTheDocument();
    expect(screen.getByText('Judge Not?')).toBeInTheDocument();
    expect(screen.getByText('Saved locally and ready right now')).toBeInTheDocument();
    immediate.unmount();

    // 2. If loading=true and note is missing, watchdog surfaces visible recovery UI at 1.5s
    useNotesMock.mockReturnValue({ notes: [], loading: true });
    const stuck = render(
      <NoteReadView noteId="missing-stuck" onBack={vi.fn()} onEdit={vi.fn()} />,
    );
    expect(screen.queryByTestId('note-read-watchdog')).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(NOTE_READ_WATCHDOG_MS + 50);
    });
    expect(screen.getByTestId('note-read-watchdog')).toHaveTextContent(/Recovering/i);
    expect(screen.getByTestId('watchdog-reload-btn')).toBeInTheDocument();
    expect(screen.getByTestId('watchdog-sync-details-btn')).toBeInTheDocument();
    expect(getTraceEvents().some((e) => e.name === 'watchdog.triggered')).toBe(true);
    stuck.unmount();
  });

  it('EditorView blank-screen watchdog auto-recovers within 1.5s when stuck loading AND immediately on degenerate phone viewport', () => {
    vi.useFakeTimers();
    const vvListeners: Record<string, Set<() => void>> = { resize: new Set(), scroll: new Set() };
    const vv = {
      width: 375,
      height: 370,
      offsetTop: 0,
      addEventListener: (ev: string, fn: () => void) => vvListeners[ev]?.add(fn),
      removeEventListener: (ev: string, fn: () => void) => vvListeners[ev]?.delete(fn),
    };
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 667 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });

    useNotesMock.mockReturnValue({
      notes: [],
      loading: true,
      pendingNoteIds: new Set<string>(),
      addNote: vi.fn(),
      updateNote: vi.fn(),
      removeNote: vi.fn(),
      generateNoteId: vi.fn(() => 'gen-1'),
    });

    // 1. Stuck loading on existingNoteId -> auto-recovers at 1.5s with visible recovery UI
    const stuck = render(<EditorView existingNoteId="stuck-note" />);
    act(() => {
      vi.advanceTimersByTime(EDITOR_WATCHDOG_MS + 50);
    });
    expect(screen.getByTestId('blank-watchdog-recovery')).toHaveTextContent(/Recovering/i);
    expect(screen.getByTestId('watchdog-reload-btn')).toBeInTheDocument();
    expect(screen.getByTestId('watchdog-sync-details-btn')).toBeInTheDocument();
    expect(
      getTraceEvents().some(
        (e) => e.name === 'watchdog.triggered' && e.meta?.reason === 'stuck_loading',
      ),
    ).toBe(true);
    stuck.unmount();

    // 2. Degenerate viewport (height = 0) while in phone focus mode -> auto-exits focus mode immediately
    resetPerfTraceForTests();
    const deg = render(<EditorView />);
    const pm = deg.container.querySelector('.ProseMirror') as HTMLElement;
    fireEvent.focus(pm);
    expect(screen.getByTestId('editor-root')).toHaveAttribute('data-phone-focus-mode', 'true');

    vv.height = 0;
    act(() => {
      vvListeners.resize.forEach((fn) => fn());
    });
    expect(screen.getByTestId('editor-root')).toHaveAttribute('data-phone-focus-mode', 'false');
    expect(screen.getByTestId('blank-watchdog-recovery')).toBeInTheDocument();
    expect(
      getTraceEvents().some(
        (e) => e.name === 'watchdog.triggered' && e.meta?.reason === 'degenerate_viewport',
      ),
    ).toBe(true);
    deg.unmount();
  });

  it('meets paste timing budget (5 KB & 30 KB Apple Notes HTML) and toolbar format budget (<100ms on 30 KB nested-list note) with cached note-body sanitization', async () => {
    const user = userEvent.setup();
    const editorRef = createRef<TipTapEditorHandle>();
    const onBodyActivity = vi.fn();

    const { container } = render(
      <TipTapEditor
        ref={editorRef}
        content="<p>Top sermon line</p>"
        contentVersion={0}
        onChange={vi.fn()}
        onBodyActivity={onBodyActivity}
        deferHtmlOnUpdate={true}
      />,
    );
    await screen.findByText('Top sermon line');
    const proseMirror = container.querySelector('.ProseMirror') as HTMLElement;
    fireEvent.focus(proseMirror);

    const html5k = buildAppleNotesHtml(5_500);
    const html30k = buildAppleNotesHtml(30_500);

    // 1. Measure 5 KB Apple-Notes-style paste
    const paste5 = new Event('paste', { bubbles: true, cancelable: true }) as Event & {
      clipboardData: { getData: (type: string) => string; types: string[] };
    };
    Object.defineProperty(paste5, 'clipboardData', {
      value: {
        types: ['text/html', 'text/plain'],
        getData: (t: string) =>
          t === 'text/html' ? html5k : t === 'text/plain' ? 'plain 5k' : '',
      },
    });
    const t5Start = getPerfNow();
    fireEvent(proseMirror, paste5);
    const paste5Ms = getPerfNow() - t5Start;

    // 2. Measure 30 KB Apple-Notes-style paste
    const paste30 = new Event('paste', { bubbles: true, cancelable: true }) as Event & {
      clipboardData: { getData: (type: string) => string; types: string[] };
    };
    Object.defineProperty(paste30, 'clipboardData', {
      value: {
        types: ['text/html', 'text/plain'],
        getData: (t: string) =>
          t === 'text/html' ? html30k : t === 'text/plain' ? 'plain 30k' : '',
      },
    });
    const t30Start = getPerfNow();
    fireEvent(proseMirror, paste30);
    const paste30Ms = getPerfNow() - t30Start;

    // Paste completes rapidly and records content-free trace
    expect(paste5Ms).toBeLessThan(250);
    expect(paste30Ms).toBeLessThan(500);
    await waitFor(() =>
      expect(getTraceEvents().filter((e) => e.name === 'editor.paste').length).toBeGreaterThanOrEqual(
        2,
      ),
    );
    const pasteTraceJson = JSON.stringify(getTraceEvents());
    expect(pasteTraceJson).not.toContain('Grace and Humility');
    expect(pasteTraceJson).not.toContain('mercy triumphs over judgment');

    // 3. Measure toolbar format command + render on the >=30 KB nested-list note (<100ms budget)
    // Query the already-mounted button once outside the timer and warm up (also lifting out of
    // the 3-level nested pasted <ul> so each measured click genuinely toggles bulletList on/off)
    // to avoid cold user-event CSSOM/JIT noise under parallel test-worker CPU contention, then
    // take the median of N=7 real toggle clicks alongside the in-app editor.toolbar traces.
    const bulletBtn = screen.getByTitle('Bullet List');
    for (let w = 0; w < 8 && bulletBtn.getAttribute('aria-pressed') === 'true'; w++) {
      await user.click(bulletBtn);
    }
    expect(bulletBtn.getAttribute('aria-pressed')).toBe('false');
    await waitFor(() =>
      expect(
        getTraceEvents().some((e) => e.name === 'editor.toolbar' && e.meta?.cmd === 'bulletList'),
      ).toBe(true),
    );

    const RUNS = 7;
    const toolbarClickSamplesMs: number[] = [];
    const toolbarTraceSyncMs: number[] = [];
    const toolbarTraceRenderMs: number[] = [];

    for (let i = 0; i < RUNS; i++) {
      const beforeCount = getTraceEvents().filter(
        (e) => e.name === 'editor.toolbar' && e.meta?.cmd === 'bulletList',
      ).length;
      const pressedBefore = bulletBtn.getAttribute('aria-pressed');
      const tFmtStart = getPerfNow();
      await user.click(bulletBtn);
      toolbarClickSamplesMs.push(getPerfNow() - tFmtStart);
      expect(bulletBtn.getAttribute('aria-pressed')).not.toBe(pressedBefore);

      await waitFor(() => {
        const toolbarEvents = getTraceEvents().filter(
          (e) => e.name === 'editor.toolbar' && e.meta?.cmd === 'bulletList',
        );
        expect(toolbarEvents.length).toBeGreaterThan(beforeCount);
      });
      const toolbarEvents = getTraceEvents().filter(
        (e) => e.name === 'editor.toolbar' && e.meta?.cmd === 'bulletList',
      );
      const latest = toolbarEvents[toolbarEvents.length - 1];
      if (typeof latest?.durationMs === 'number') {
        toolbarTraceSyncMs.push(latest.durationMs);
      }
      if (typeof latest?.meta?.renderMs === 'number') {
        toolbarTraceRenderMs.push(latest.meta.renderMs);
      }
    }

    const medianOf = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b);
      return sorted[Math.floor(sorted.length / 2)];
    };
    const fmtMedianMs = medianOf(toolbarClickSamplesMs);
    const traceSyncMedianMs = medianOf(toolbarTraceSyncMs);
    const traceRenderMedianMs = medianOf(toolbarTraceRenderMs);

    expect(fmtMedianMs).toBeLessThan(100);
    expect(traceSyncMedianMs).toBeLessThan(50);
    expect(traceRenderMedianMs).toBeLessThan(100);

    // 4. Measure cold vs cached sanitizeNoteBodyHtml on 30 KB note
    const tSanCold0 = getPerfNow();
    const clean1 = sanitizeNoteBodyHtml(html30k);
    const sanColdMs = getPerfNow() - tSanCold0;
    const tSanWarm0 = getPerfNow();
    const clean2 = sanitizeNoteBodyHtml(html30k);
    const sanWarmMs = getPerfNow() - tSanWarm0;

    expect(clean2).toBe(clean1);
    expect(sanWarmMs).toBeLessThan(5);
    expect(sanWarmMs).toBeLessThanOrEqual(sanColdMs + 1);

    const printPerfTable = Boolean(
      (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
        ?.PRINT_PERF_TABLE,
    );
    if (printPerfTable) {
      console.info(
        JSON.stringify({
          html5kBytes: html5k.length,
          paste5Ms: Number(paste5Ms.toFixed(2)),
          html30kBytes: html30k.length,
          paste30Ms: Number(paste30Ms.toFixed(2)),
          toolbarBullet30kMedianMs: Number(fmtMedianMs.toFixed(2)),
          toolbarBullet30kSamplesMs: toolbarClickSamplesMs.map((v) => Number(v.toFixed(2))),
          toolbarTraceSyncMedianMs: Number(traceSyncMedianMs.toFixed(2)),
          toolbarTraceRenderMedianMs: Number(traceRenderMedianMs.toFixed(2)),
          sanitize30kColdMs: Number(sanColdMs.toFixed(2)),
          sanitize30kCachedMs: Number(sanWarmMs.toFixed(3)),
          pasteTraces: getTraceEvents().filter((e) => e.name === 'editor.paste'),
          toolbarTraces: getTraceEvents().filter((e) => e.name === 'editor.toolbar'),
        }),
      );
    }
  });
});
