import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {
  Bold,
  Italic,
  List,
  ListOrdered,
  Heading2,
  Heading3,
  Quote,
  Type,
  BookOpen,
  MoreHorizontal,
} from 'lucide-react';
import {
  forwardRef,
  memo,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { getPerfNow, recordSampledKeystroke, recordTrace } from '../../lib/perfTrace';

const FONT_SIZES = ['prose-sm', 'prose-base', 'prose-lg', 'prose-xl'];

export interface EditorViewportSnapshot {
  from: number;
  to: number;
  wasFocused: boolean;
  scrollTop: number;
}

export interface TipTapEditorHandle {
  captureState: () => EditorViewportSnapshot | null;
  restoreState: (snapshot: EditorViewportSnapshot | null) => void;
  getHTML: () => string;
  focus: () => void;
  blur: () => void;
}

export interface TipTapPassageAction {
  label: string;
  hasPassage: boolean;
  onClick: () => void;
}

export interface TipTapEditorProps {
  content: string;
  contentVersion?: number;
  onChange: (html: string) => void;
  onBodyActivity?: (hasText: boolean) => void;
  deferHtmlOnUpdate?: boolean;
  onFocusChange?: (focused: boolean) => void;
  phoneFocusMode?: boolean;
  isPhoneViewport?: boolean;
  passageAction?: TipTapPassageAction;
  onDone?: () => void;
}

type ProseMirrorDocLike = {
  descendants: (callback: (node: { isText?: boolean; text?: string }) => boolean | void) => void;
};

// O(1) early-exit check for visible text so large (>=30 KB) notes never concatenate full doc text per keystroke
function hasNonWhitespaceText(doc: ProseMirrorDocLike): boolean {
  let found = false;
  doc.descendants((node) => {
    if (found) return false;
    if (node.isText && node.text && /\S/.test(node.text)) {
      found = true;
      return false;
    }
    return undefined;
  });
  return found;
}

const FMT_BOLD = 1;
const FMT_ITALIC = 2;
const FMT_BULLET = 4;
const FMT_ORDERED = 8;
const FMT_H2 = 16;
const FMT_H3 = 32;
const FMT_QUOTE = 64;

function computeFormatMask(editor: {
  isActive: (name: string, attrs?: Record<string, unknown>) => boolean;
}): number {
  let mask = 0;
  if (editor.isActive('bold')) mask |= FMT_BOLD;
  if (editor.isActive('italic')) mask |= FMT_ITALIC;
  if (editor.isActive('bulletList')) mask |= FMT_BULLET;
  if (editor.isActive('orderedList')) mask |= FMT_ORDERED;
  if (editor.isActive('heading', { level: 2 })) mask |= FMT_H2;
  if (editor.isActive('heading', { level: 3 })) mask |= FMT_H3;
  if (editor.isActive('blockquote')) mask |= FMT_QUOTE;
  return mask;
}

export const TipTapEditor = memo(forwardRef<TipTapEditorHandle, TipTapEditorProps>(
  function TipTapEditor(
    {
      content,
      contentVersion,
      onChange,
      onBodyActivity,
      deferHtmlOnUpdate = false,
      onFocusChange,
      phoneFocusMode = false,
      isPhoneViewport = false,
      passageAction,
      onDone,
    },
    ref,
  ) {
    const [fontSizeIndex, setFontSizeIndex] = useState(1); // default 'prose-base' (16px)
    const [isEditorFocused, setIsEditorFocused] = useState(false);
    const [isMoreFormatOpen, setIsMoreFormatOpen] = useState(false);
    const [formatMask, setFormatMask] = useState(0);
    const [isDocEmpty, setIsDocEmpty] = useState<boolean>(
      () => content.replace(/<[^>]+>/g, '').trim().length === 0,
    );
    const [isMobile, setIsMobile] = useState<boolean>(() =>
      typeof window !== 'undefined' ? window.innerWidth < 768 : false,
    );
    const [keyboardOffset, setKeyboardOffset] = useState(0);
    const bodyScrollRef = useRef<HTMLDivElement>(null);
    const toolbarRef = useRef<HTMLDivElement>(null);
    const toolbarInteractingRef = useRef(false);
    const toolbarInteractTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const lastSelectionRef = useRef<{ from: number; to: number } | null>(null);
    const lastFormatMaskStateRef = useRef<unknown>(null);
    const appliedContentVersionRef = useRef<number | undefined>(contentVersion);
    const lastSyncedExternalContentRef = useRef<string>(content);
    const pendingPasteRef = useRef<{
      startedMs: number;
      htmlBytes: number;
      textBytes: number;
    } | null>(null);
    const onChangeRef = useRef(onChange);
    const onBodyActivityRef = useRef(onBodyActivity);
    const deferHtmlRef = useRef(deferHtmlOnUpdate);
    const onFocusChangeRef = useRef(onFocusChange);
    useEffect(() => {
      onChangeRef.current = onChange;
      onBodyActivityRef.current = onBodyActivity;
      deferHtmlRef.current = deferHtmlOnUpdate;
      onFocusChangeRef.current = onFocusChange;
    }, [onChange, onBodyActivity, deferHtmlOnUpdate, onFocusChange]);

    useEffect(() => {
      return () => {
        if (toolbarInteractTimerRef.current) {
          clearTimeout(toolbarInteractTimerRef.current);
          toolbarInteractTimerRef.current = null;
        }
      };
    }, []);

    const syncFormatMask = (ed: {
      state?: unknown;
      isActive: (name: string, attrs?: Record<string, unknown>) => boolean;
    }) => {
      if (ed.state !== undefined && lastFormatMaskStateRef.current === ed.state) {
        return;
      }
      lastFormatMaskStateRef.current = ed.state ?? null;
      const next = computeFormatMask(ed);
      setFormatMask((prev) => (prev === next ? prev : next));
    };

    const editor = useEditor({
      extensions: [StarterKit],
      content,
      onUpdate: ({ editor }) => {
        const updateStart = getPerfNow();
        lastSelectionRef.current = {
          from: editor.state.selection.from,
          to: editor.state.selection.to,
        };
        syncFormatMask(editor);
        const hasText = hasNonWhitespaceText(editor.state.doc);
        setIsDocEmpty((prev) => (prev === !hasText ? prev : !hasText));
        if (deferHtmlRef.current && onBodyActivityRef.current) {
          onBodyActivityRef.current(hasText);
        } else {
          onChangeRef.current(editor.getHTML());
        }
        const handlerMs = getPerfNow() - updateStart;
        const pasteMeta = pendingPasteRef.current;
        if (pasteMeta) {
          pendingPasteRef.current = null;
          const parseInsertMs = getPerfNow() - pasteMeta.startedMs;
          const finishPasteTrace = (renderMs: number) => {
            recordTrace('editor.paste', {
              durationMs: parseInsertMs,
              meta: {
                htmlBytes: pasteMeta.htmlBytes,
                textBytes: pasteMeta.textBytes,
                renderMs,
              },
            });
          };
          if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
            window.requestAnimationFrame(() => {
              finishPasteTrace(getPerfNow() - pasteMeta.startedMs);
            });
          } else {
            finishPasteTrace(parseInsertMs);
          }
        } else {
          recordSampledKeystroke(handlerMs);
        }
      },
      onSelectionUpdate: ({ editor }) => {
        lastSelectionRef.current = {
          from: editor.state.selection.from,
          to: editor.state.selection.to,
        };
        syncFormatMask(editor);
      },
      onFocus: ({ editor }) => {
        toolbarInteractingRef.current = false;
        lastSelectionRef.current = {
          from: editor.state.selection.from,
          to: editor.state.selection.to,
        };
        syncFormatMask(editor);
        setIsEditorFocused(true);
        recordTrace('editor.focus', { meta: { docSize: editor.state.doc.content.size } });
        onFocusChangeRef.current?.(true);
      },
      onBlur: ({ editor, event }) => {
        lastSelectionRef.current = {
          from: editor.state.selection.from,
          to: editor.state.selection.to,
        };
        // On iOS Safari, tapping a formatting toolbar button can fire blur on contenteditable
        // before click reaches the button. Keep focus mode mounted until the toolbar tap completes.
        const relatedTarget = event?.relatedTarget;
        const movingToToolbar =
          toolbarInteractingRef.current ||
          (relatedTarget instanceof Node && Boolean(toolbarRef.current?.contains(relatedTarget)));
        if (movingToToolbar) {
          return;
        }
        setIsEditorFocused(false);
        setIsMoreFormatOpen(false);
        recordTrace('editor.blur');
        onFocusChangeRef.current?.(false);
      },
      editorProps: {
        attributes: {
          class: 'focus:outline-none min-h-[240px] sm:min-h-[50vh] pb-8 sm:pb-32 h-full',
        },
        handleDOMEvents: {
          paste: (_view, event) => {
            const clip = (event as ClipboardEvent).clipboardData;
            const htmlBytes = clip ? clip.getData('text/html').length : 0;
            const textBytes = clip ? clip.getData('text/plain').length : 0;
            pendingPasteRef.current = {
              startedMs: getPerfNow(),
              htmlBytes,
              textBytes,
            };
            return false;
          },
        },
      },
    });

    useImperativeHandle(
      ref,
      () => ({
        captureState: () => {
          if (!editor) return null;
          return {
            from: editor.state.selection.from,
            to: editor.state.selection.to,
            wasFocused: editor.isFocused,
            scrollTop: bodyScrollRef.current?.scrollTop ?? 0,
          };
        },
        restoreState: (snapshot) => {
          if (!editor || !snapshot) return;
          const docSize = editor.state.doc.content.size;
          const safeFrom = Math.max(0, Math.min(snapshot.from, docSize));
          const safeTo = Math.max(0, Math.min(snapshot.to, docSize));
          if (snapshot.wasFocused) {
            editor.chain().focus().setTextSelection({ from: safeFrom, to: safeTo }).run();
          } else {
            editor.commands.setTextSelection({ from: safeFrom, to: safeTo });
          }
          if (bodyScrollRef.current) {
            bodyScrollRef.current.scrollTop = snapshot.scrollTop;
          }
        },
        getHTML: () => editor?.getHTML() ?? '',
        focus: () => {
          editor?.commands.focus();
        },
        blur: () => {
          editor?.commands.blur();
        },
      }),
      [editor],
    );

    // Apply external content ONLY on genuine hydration / note-switch / restore / reset
    // (explicit contentVersion bump, or string prop change for standalone callers).
    // NEVER overwrite user or toolbar edits on blur or rerender, and never emitUpdate on hydration.
    useEffect(() => {
      if (!editor) return;
      if (contentVersion !== undefined) {
        if (contentVersion === appliedContentVersionRef.current) return;
        appliedContentVersionRef.current = contentVersion;
        lastSyncedExternalContentRef.current = content;
        editor.commands.setContent(content, { emitUpdate: false });
        return;
      }
      if (content === lastSyncedExternalContentRef.current) return;
      lastSyncedExternalContentRef.current = content;
      if (!editor.isFocused) {
        editor.commands.setContent(content, { emitUpdate: false });
      }
    }, [content, contentVersion, editor]);

    // Close overflow formatting popover automatically when not in focus mode
    const showMoreFormatPopover = phoneFocusMode && isMoreFormatOpen;

    // Track viewport width & mobile virtual keyboard offset (rAF-throttled on scroll/resize, immediate on resume)
    useEffect(() => {
      if (typeof window === 'undefined') return;
      let rafId: number | null = null;

      const updateViewport = () => {
        const nextMobile = window.innerWidth < 768;
        setIsMobile((prev) => (prev === nextMobile ? prev : nextMobile));
        if (window.visualViewport) {
          const vv = window.visualViewport;
          const safeInnerHeight = Math.max(1, Math.round(window.innerHeight || 768));
          const clampedHeight =
            typeof vv.height === 'number' && Number.isFinite(vv.height) && vv.height > 0
              ? Math.max(1, Math.min(safeInnerHeight, Math.round(vv.height)))
              : safeInnerHeight;
          const clampedOffsetTop =
            typeof vv.offsetTop === 'number' && Number.isFinite(vv.offsetTop)
              ? Math.max(0, Math.min(Math.max(0, safeInnerHeight - clampedHeight), Math.round(vv.offsetTop)))
              : 0;
          const offset = Math.max(
            0,
            Math.min(safeInnerHeight, Math.round(safeInnerHeight - (clampedHeight + clampedOffsetTop))),
          );
          setKeyboardOffset((prev) => (prev === offset ? prev : offset));
        } else {
          setKeyboardOffset((prev) => (prev === 0 ? prev : 0));
        }
      };

      const scheduleViewportUpdate = () => {
        if (typeof window.requestAnimationFrame === 'function') {
          if (rafId !== null) return;
          rafId = window.requestAnimationFrame(() => {
            rafId = null;
            updateViewport();
          });
        } else {
          updateViewport();
        }
      };

      const handleVisibilityChange = () => {
        if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
          updateViewport();
        }
      };

      updateViewport();
      window.addEventListener('resize', scheduleViewportUpdate);
      window.addEventListener('orientationchange', updateViewport);
      window.addEventListener('pageshow', updateViewport);
      window.addEventListener('focus', updateViewport);
      document.addEventListener('visibilitychange', handleVisibilityChange);
      window.visualViewport?.addEventListener('resize', scheduleViewportUpdate);
      window.visualViewport?.addEventListener('scroll', scheduleViewportUpdate);
      return () => {
        if (rafId !== null && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(rafId);
        }
        window.removeEventListener('resize', scheduleViewportUpdate);
        window.removeEventListener('orientationchange', updateViewport);
        window.removeEventListener('pageshow', updateViewport);
        window.removeEventListener('focus', updateViewport);
        document.removeEventListener('visibilitychange', handleVisibilityChange);
        window.visualViewport?.removeEventListener('resize', scheduleViewportUpdate);
        window.visualViewport?.removeEventListener('scroll', scheduleViewportUpdate);
      };
    }, []);

    if (!editor) {
      return null;
    }

    const cycleFontSize = () => {
      if (isPhoneViewport || phoneFocusMode) {
        // Never drop below prose-base (16px) on phones so iOS never auto-zooms
        setFontSizeIndex((prev) => (prev < 1 ? 1 : prev >= 3 ? 1 : prev + 1));
        return;
      }
      setFontSizeIndex((prev) => (prev + 1) % FONT_SIZES.length);
    };

    const dockAboveKeyboard = !phoneFocusMode && isMobile && isEditorFocused;
    const effectiveFontClass =
      (isPhoneViewport || phoneFocusMode) && fontSizeIndex === 0
        ? 'prose-base'
        : FONT_SIZES[fontSizeIndex];

    // Prevent toolbar taps from blurring the editor or unmounting the phone focus bar before onClick runs
    const markToolbarInteraction = () => {
      toolbarInteractingRef.current = true;
      if (toolbarInteractTimerRef.current) {
        clearTimeout(toolbarInteractTimerRef.current);
      }
      toolbarInteractTimerRef.current = setTimeout(() => {
        toolbarInteractingRef.current = false;
        toolbarInteractTimerRef.current = null;
      }, 400);
    };

    const clearToolbarInteraction = () => {
      toolbarInteractingRef.current = false;
      if (toolbarInteractTimerRef.current) {
        clearTimeout(toolbarInteractTimerRef.current);
        toolbarInteractTimerRef.current = null;
      }
    };

    const keepFocus = (e: React.MouseEvent) => {
      markToolbarInteraction();
      e.preventDefault();
    };

    const runToolbarCommand = (
      apply: (chain: ReturnType<typeof editor.chain>) => ReturnType<typeof editor.chain>,
      cmdName: string = 'format',
    ) => {
      const t0 = getPerfNow();
      const chain = editor.chain().focus();
      if (!editor.isFocused && lastSelectionRef.current) {
        const docSize = editor.state.doc.content.size;
        const safeFrom = Math.max(0, Math.min(lastSelectionRef.current.from, docSize));
        const safeTo = Math.max(0, Math.min(lastSelectionRef.current.to, docSize));
        chain.setTextSelection({ from: safeFrom, to: safeTo });
      }
      apply(chain).run();
      clearToolbarInteraction();
      syncFormatMask(editor);
      const syncMs = getPerfNow() - t0;
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          recordTrace('editor.toolbar', {
            durationMs: syncMs,
            meta: { cmd: cmdName, renderMs: getPerfNow() - t0 },
          });
        });
      } else {
        recordTrace('editor.toolbar', {
          durationMs: syncMs,
          meta: { cmd: cmdName, renderMs: syncMs },
        });
      }
    };

    const handleDoneClick = () => {
      clearToolbarInteraction();
      setIsMoreFormatOpen(false);
      editor.commands.blur();
      setIsEditorFocused(false);
      onDone?.();
    };

    const isBoldActive = (formatMask & FMT_BOLD) !== 0;
    const isItalicActive = (formatMask & FMT_ITALIC) !== 0;
    const isBulletActive = (formatMask & FMT_BULLET) !== 0;
    const isOrderedActive = (formatMask & FMT_ORDERED) !== 0;
    const isH2Active = (formatMask & FMT_H2) !== 0;
    const isH3Active = (formatMask & FMT_H3) !== 0;
    const isQuoteActive = (formatMask & FMT_QUOTE) !== 0;

    return (
      <div
        data-focus-mode={phoneFocusMode ? 'true' : 'false'}
        className={
          phoneFocusMode
            ? 'w-full flex-1 min-h-0 flex flex-col relative'
            : 'w-full flex flex-col flex-1 relative'
        }
      >
        {/* Formatting Toolbar: bottom 40px flex bar in phone focus mode, top bar otherwise */}
        {phoneFocusMode ? (
          <div
            ref={toolbarRef}
            data-testid="formatting-toolbar"
            data-sticky-mode="keyboard"
            onTouchStart={markToolbarInteraction}
            onPointerDown={markToolbarInteraction}
            className="order-2 shrink-0 relative h-10 z-30 flex items-center gap-0.5 px-1.5 bg-background/95 dark:bg-card/95 backdrop-blur-sm border-t border-border shadow-[0_-2px_10px_rgba(0,0,0,0.06)]"
          >
            {passageAction && (
              <button
                type="button"
                data-testid={
                  passageAction.hasPassage ? 'toolbar-passage-btn' : 'toolbar-add-passage-btn'
                }
                onMouseDown={keepFocus}
                onClick={() => {
                  clearToolbarInteraction();
                  passageAction.onClick();
                }}
                aria-label={
                  passageAction.hasPassage ? `View passage: ${passageAction.label}` : 'Add passage'
                }
                className="h-10 px-2.5 inline-flex items-center gap-1 rounded-md text-xs font-semibold text-primary hover:bg-primary/10 active:bg-primary/15 transition-colors shrink-0 max-w-[116px]"
              >
                <BookOpen className="w-4 h-4 shrink-0" />
                <span className="truncate">{passageAction.label}</span>
              </button>
            )}

            <div className="w-px h-5 bg-border mx-0.5 shrink-0" />

            <button
              type="button"
              title="Bold"
              aria-label="Bold"
              aria-pressed={isBoldActive}
              onMouseDown={keepFocus}
              onClick={() => runToolbarCommand((c) => c.toggleBold(), 'bold')}
              className={`h-10 min-w-[38px] px-2 inline-flex items-center justify-center rounded-md transition-colors shrink-0 ${
                isBoldActive
                  ? 'bg-primary/20 text-primary'
                  : 'hover:bg-muted text-muted-foreground'
              }`}
            >
              <Bold className="w-4 h-4" />
            </button>

            <button
              type="button"
              title="Italic"
              aria-label="Italic"
              aria-pressed={isItalicActive}
              onMouseDown={keepFocus}
              onClick={() => runToolbarCommand((c) => c.toggleItalic(), 'italic')}
              className={`h-10 min-w-[38px] px-2 inline-flex items-center justify-center rounded-md transition-colors shrink-0 ${
                isItalicActive
                  ? 'bg-primary/20 text-primary'
                  : 'hover:bg-muted text-muted-foreground'
              }`}
            >
              <Italic className="w-4 h-4" />
            </button>

            <button
              type="button"
              title="Bullet List"
              aria-label="Bullet List"
              aria-pressed={isBulletActive}
              onMouseDown={keepFocus}
              onClick={() => runToolbarCommand((c) => c.toggleBulletList(), 'bulletList')}
              className={`h-10 min-w-[38px] px-2 inline-flex items-center justify-center rounded-md transition-colors shrink-0 ${
                isBulletActive
                  ? 'bg-primary/20 text-primary'
                  : 'hover:bg-muted text-muted-foreground'
              }`}
            >
              <List className="w-4 h-4" />
            </button>

            <button
              type="button"
              title="More formatting"
              aria-label="More formatting"
              aria-expanded={showMoreFormatPopover}
              onMouseDown={keepFocus}
              onClick={() => {
                clearToolbarInteraction();
                setIsMoreFormatOpen((v) => !v);
              }}
              className={`h-10 min-w-[38px] px-2 inline-flex items-center justify-center rounded-md transition-colors shrink-0 ${
                showMoreFormatPopover ||
                isH2Active ||
                isH3Active ||
                isOrderedActive ||
                isQuoteActive
                  ? 'bg-primary/20 text-primary'
                  : 'hover:bg-muted text-muted-foreground'
              }`}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            <div className="flex-1 min-w-0" />

            <button
              type="button"
              data-testid="keyboard-done-btn"
              onMouseDown={keepFocus}
              onClick={handleDoneClick}
              className="h-10 px-2.5 inline-flex items-center justify-center rounded-md text-xs font-bold text-primary hover:bg-primary/10 active:bg-primary/15 transition-colors shrink-0"
            >
              Done
            </button>

            {/* Compact overflow formatting strip directly above the 40px toolbar */}
            {showMoreFormatPopover && (
              <div
                data-testid="more-formatting-popover"
                className="absolute bottom-full left-2 right-2 mb-1.5 flex items-center justify-around gap-1 px-2 py-1 rounded-xl border border-border bg-card shadow-lg z-40"
              >
                <button
                  type="button"
                  title="Heading 2"
                  aria-label="Heading 2"
                  aria-pressed={isH2Active}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    runToolbarCommand((c) => c.toggleHeading({ level: 2 }), 'h2');
                    setIsMoreFormatOpen(false);
                  }}
                  className={`h-10 min-w-[40px] px-2 inline-flex items-center justify-center rounded-md transition-colors ${
                    isH2Active
                      ? 'bg-primary/20 text-primary'
                      : 'hover:bg-muted text-muted-foreground'
                  }`}
                >
                  <Heading2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  title="Heading 3"
                  aria-label="Heading 3"
                  aria-pressed={isH3Active}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    runToolbarCommand((c) => c.toggleHeading({ level: 3 }), 'h3');
                    setIsMoreFormatOpen(false);
                  }}
                  className={`h-10 min-w-[40px] px-2 inline-flex items-center justify-center rounded-md transition-colors ${
                    isH3Active
                      ? 'bg-primary/20 text-primary'
                      : 'hover:bg-muted text-muted-foreground'
                  }`}
                >
                  <Heading3 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  title="Numbered List"
                  aria-label="Numbered List"
                  aria-pressed={isOrderedActive}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    runToolbarCommand((c) => c.toggleOrderedList(), 'orderedList');
                    setIsMoreFormatOpen(false);
                  }}
                  className={`h-10 min-w-[40px] px-2 inline-flex items-center justify-center rounded-md transition-colors ${
                    isOrderedActive
                      ? 'bg-primary/20 text-primary'
                      : 'hover:bg-muted text-muted-foreground'
                  }`}
                >
                  <ListOrdered className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  title="Quote"
                  aria-label="Quote"
                  aria-pressed={isQuoteActive}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    runToolbarCommand((c) => c.toggleBlockquote(), 'blockquote');
                    setIsMoreFormatOpen(false);
                  }}
                  className={`h-10 min-w-[40px] px-2 inline-flex items-center justify-center rounded-md transition-colors ${
                    isQuoteActive
                      ? 'bg-primary/20 text-primary'
                      : 'hover:bg-muted text-muted-foreground'
                  }`}
                >
                  <Quote className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  title="Change Font Size"
                  aria-label="Change Font Size"
                  onMouseDown={keepFocus}
                  onClick={() => {
                    clearToolbarInteraction();
                    cycleFontSize();
                  }}
                  className="h-10 min-w-[40px] px-2 inline-flex items-center justify-center rounded-md transition-colors hover:bg-muted text-primary"
                >
                  <Type className="w-4 h-4 font-bold" />
                </button>
              </div>
            )}
          </div>
        ) : (
          <div
            ref={toolbarRef}
            data-testid="formatting-toolbar"
            data-sticky-mode={dockAboveKeyboard ? 'keyboard' : 'inline'}
            style={dockAboveKeyboard ? { bottom: `${keyboardOffset}px` } : undefined}
            onTouchStart={markToolbarInteraction}
            onPointerDown={markToolbarInteraction}
            className={
              dockAboveKeyboard
                ? 'order-1 fixed left-0 right-0 z-50 flex items-center gap-1 px-2 py-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] bg-background/95 dark:bg-card/95 backdrop-blur-sm border-t border-border shadow-[0_-2px_12px_rgba(0,0,0,0.08)] overflow-x-auto no-scrollbar'
                : 'order-1 relative md:sticky md:top-12 md:z-20 flex flex-wrap items-center gap-1 p-1.5 sm:p-2 bg-background/95 supports-[backdrop-filter]:bg-background/80 backdrop-blur border border-border rounded-t-xl shadow-sm w-full transition-all duration-200'
            }
          >
            <button
              type="button"
              title="Bold"
              aria-pressed={isBoldActive}
              onMouseDown={keepFocus}
              onClick={() => runToolbarCommand((c) => c.toggleBold(), 'bold')}
              className={`p-2 rounded-md transition-colors shrink-0 ${
                isBoldActive
                  ? 'bg-primary/20 text-primary'
                  : 'hover:bg-muted text-muted-foreground'
              }`}
            >
              <Bold className="w-4 h-4" />
            </button>
            <button
              type="button"
              title="Italic"
              aria-pressed={isItalicActive}
              onMouseDown={keepFocus}
              onClick={() => runToolbarCommand((c) => c.toggleItalic(), 'italic')}
              className={`p-2 rounded-md transition-colors shrink-0 ${
                isItalicActive
                  ? 'bg-primary/20 text-primary'
                  : 'hover:bg-muted text-muted-foreground'
              }`}
            >
              <Italic className="w-4 h-4" />
            </button>
            <div className="w-px h-5 bg-border mx-0.5 shrink-0" />
            <button
              type="button"
              title="Heading 2"
              aria-pressed={isH2Active}
              onMouseDown={keepFocus}
              onClick={() => runToolbarCommand((c) => c.toggleHeading({ level: 2 }), 'h2')}
              className={`p-2 rounded-md transition-colors shrink-0 ${
                isH2Active
                  ? 'bg-primary/20 text-primary'
                  : 'hover:bg-muted text-muted-foreground'
              }`}
            >
              <Heading2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              title="Heading 3"
              aria-pressed={isH3Active}
              onMouseDown={keepFocus}
              onClick={() => runToolbarCommand((c) => c.toggleHeading({ level: 3 }), 'h3')}
              className={`p-2 rounded-md transition-colors shrink-0 ${
                isH3Active
                  ? 'bg-primary/20 text-primary'
                  : 'hover:bg-muted text-muted-foreground'
              }`}
            >
              <Heading3 className="w-4 h-4" />
            </button>
            <div className="w-px h-5 bg-border mx-0.5 shrink-0" />
            <button
              type="button"
              title="Bullet List"
              aria-pressed={isBulletActive}
              onMouseDown={keepFocus}
              onClick={() => runToolbarCommand((c) => c.toggleBulletList(), 'bulletList')}
              className={`p-2 rounded-md transition-colors shrink-0 ${
                isBulletActive
                  ? 'bg-primary/20 text-primary'
                  : 'hover:bg-muted text-muted-foreground'
              }`}
            >
              <List className="w-4 h-4" />
            </button>
            <button
              type="button"
              title="Numbered List"
              aria-pressed={isOrderedActive}
              onMouseDown={keepFocus}
              onClick={() => runToolbarCommand((c) => c.toggleOrderedList(), 'orderedList')}
              className={`p-2 rounded-md transition-colors shrink-0 ${
                isOrderedActive
                  ? 'bg-primary/20 text-primary'
                  : 'hover:bg-muted text-muted-foreground'
              }`}
            >
              <ListOrdered className="w-4 h-4" />
            </button>
            <button
              type="button"
              title="Quote"
              aria-pressed={isQuoteActive}
              onMouseDown={keepFocus}
              onClick={() => runToolbarCommand((c) => c.toggleBlockquote(), 'blockquote')}
              className={`p-2 rounded-md transition-colors shrink-0 ${
                isQuoteActive
                  ? 'bg-primary/20 text-primary'
                  : 'hover:bg-muted text-muted-foreground'
              }`}
            >
              <Quote className="w-4 h-4" />
            </button>

            <div className="flex-1" />

            <button
              type="button"
              title="Change Font Size"
              onMouseDown={keepFocus}
              onClick={() => {
                clearToolbarInteraction();
                cycleFontSize();
              }}
              className="p-2 flex items-center justify-center rounded-md transition-colors hover:bg-muted text-primary shrink-0"
            >
              <Type className="w-4 h-4 font-bold" />
            </button>
          </div>
        )}

        {/* Writing Canvas — stable DOM position so focus/caret/scroll are never lost on mode change */}
        <div
          ref={bodyScrollRef}
          data-testid="editor-writing-area"
          onClick={(e) => {
            const target = e.target as Node | null;
            const proseEl = bodyScrollRef.current?.querySelector('.ProseMirror');
            if (
              !editor.isFocused ||
              (target && proseEl && target !== proseEl && !proseEl.contains(target))
            ) {
              editor.commands.focus('end');
            }
          }}
          className={
            phoneFocusMode
              ? `order-1 relative flex flex-col flex-1 min-h-0 overflow-y-auto overscroll-contain px-3.5 py-2.5 bg-background sanctuary-editor-prose prose dark:prose-invert ${effectiveFontClass} max-w-full cursor-text`
              : `order-2 relative flex flex-col px-3.5 py-3.5 md:px-8 md:py-6 bg-card shadow-sm border-x border-b border-border ${
                  dockAboveKeyboard ? 'border-t rounded-xl' : 'rounded-b-xl'
                } ${
                  isPhoneViewport ? 'flex-1 min-h-[240px]' : 'min-h-[55vh]'
                } sanctuary-editor-prose prose dark:prose-invert ${effectiveFontClass} max-w-full transition-all duration-200 cursor-text`
          }
        >
          {isDocEmpty && (
            <div
              aria-hidden="true"
              data-testid="editor-body-placeholder"
              className="pointer-events-none select-none absolute top-3.5 left-3.5 md:top-6 md:left-8 text-muted-foreground/60 text-base leading-normal"
            >
              Tap to start writing your sermon notes…
            </div>
          )}
          <EditorContent
            editor={editor}
            className="flex-1 flex flex-col min-h-[240px] h-full"
          />
        </div>
      </div>
    );
  },
));
