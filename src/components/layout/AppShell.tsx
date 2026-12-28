import { useState, useEffect } from 'react';
import {
  BookOpen,
  CalendarCheck,
  FileText,
  Plus,
  Users,
  Compass,
  LineChart,
  MoreHorizontal,
} from 'lucide-react';
import { useTheme } from '../theme-provider';
import { SyncIndicator } from '../common/SyncIndicator';

export function AppShell({
  children,
  activeTab = 'plan',
  setActiveTab = () => {},
  advancedViews = false,
  hideHeader = false,
}: {
  children: React.ReactNode;
  activeTab?: string;
  setActiveTab?: (tab: string) => void;
  advancedViews?: boolean;
  hideHeader?: boolean;
}) {
  const { theme, setTheme } = useTheme();
  const [isKeyboardVisible, setIsKeyboardVisible] = useState(false);

  useEffect(() => {
    const handleFocus = () => {
      const activeEl = document.activeElement;
      if (
        activeEl &&
        (activeEl.tagName === 'INPUT' ||
          activeEl.tagName === 'TEXTAREA' ||
          (activeEl as HTMLElement).contentEditable === 'true')
      ) {
        setIsKeyboardVisible(true);
      }
    };

    const handleBlur = () => {
      setTimeout(() => {
        const activeEl = document.activeElement;
        if (
          !(
            activeEl &&
            (activeEl.tagName === 'INPUT' ||
              activeEl.tagName === 'TEXTAREA' ||
              (activeEl as HTMLElement).contentEditable === 'true')
          )
        ) {
          setIsKeyboardVisible(false);
        }
      }, 100);
    };

    document.addEventListener('focusin', handleFocus);
    document.addEventListener('focusout', handleBlur);

    let resizeRafId: number | null = null;

    const handleResize = () => {
      if (!window.visualViewport) {
        const activeEl = document.activeElement;
        const isEditableFocused = Boolean(
          activeEl &&
            (activeEl.tagName === 'INPUT' ||
              activeEl.tagName === 'TEXTAREA' ||
              (activeEl as HTMLElement).contentEditable === 'true'),
        );
        if (!isEditableFocused) {
          setIsKeyboardVisible((prev) => (prev ? false : prev));
        }
        return;
      }
      const vvHeight = window.visualViewport.height;
      const isVisible =
        Number.isFinite(vvHeight) && vvHeight > 0 && vvHeight < window.innerHeight * 0.85;
      if (isVisible) {
        setIsKeyboardVisible((prev) => (prev ? prev : true));
      } else {
        const activeEl = document.activeElement;
        const isEditableFocused = Boolean(
          activeEl &&
            (activeEl.tagName === 'INPUT' ||
              activeEl.tagName === 'TEXTAREA' ||
              (activeEl as HTMLElement).contentEditable === 'true'),
        );
        if (!isEditableFocused) {
          setIsKeyboardVisible((prev) => (prev ? false : prev));
        }
      }
    };

    const scheduleResize = () => {
      if (typeof window.requestAnimationFrame === 'function') {
        if (resizeRafId !== null) return;
        resizeRafId = window.requestAnimationFrame(() => {
          resizeRafId = null;
          handleResize();
        });
      } else {
        handleResize();
      }
    };

    const handleResume = () => {
      if (window.visualViewport) {
        const vvHeight = window.visualViewport.height;
        const isVisible =
          Number.isFinite(vvHeight) && vvHeight > 0 && vvHeight < window.innerHeight * 0.85;
        if (!isVisible) {
          setIsKeyboardVisible((prev) => (prev ? false : prev));
          return;
        }
      }
      handleResize();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        handleResume();
      }
    };

    window.addEventListener('pageshow', handleResume);
    window.addEventListener('focus', handleResume);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.visualViewport?.addEventListener('resize', scheduleResize);
    return () => {
      if (resizeRafId !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(resizeRafId);
      }
      document.removeEventListener('focusin', handleFocus);
      document.removeEventListener('focusout', handleBlur);
      window.removeEventListener('pageshow', handleResume);
      window.removeEventListener('focus', handleResume);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.visualViewport?.removeEventListener('resize', scheduleResize);
    };
  }, []);

  const isMoreActiveDesktop =
    activeTab === 'more' ||
    activeTab === 'settings' ||
    (!advancedViews && (activeTab === 'graph' || activeTab === 'insights'));

  const isMoreActiveMobile =
    activeTab === 'more' ||
    activeTab === 'settings' ||
    activeTab === 'graph' ||
    activeTab === 'insights';

  return (
    <div className="flex flex-col h-[100dvh] overflow-hidden bg-background text-foreground">
      {/* Top Navbar — hidden during phone keyboard-open writing focus mode */}
      {!hideHeader && (
        <header
          data-testid="app-shell-header"
          className="shrink-0 sticky top-0 z-40 border-b border-border bg-background/95 dark:bg-card/95 backdrop-blur-sm shadow-sm pt-[env(safe-area-inset-top)]"
        >
        <div className="flex h-14 items-center gap-3 px-4 md:px-6">
          <div className="flex items-center gap-2 mr-2 md:mr-6 text-foreground">
            <BookOpen className="w-6 h-6 text-primary shrink-0" />
            <h1 className="font-bold text-lg tracking-tight text-foreground hidden sm:block">
              SanctuaryNotes
            </h1>
            <h1 className="font-bold text-lg tracking-tight text-foreground sm:hidden">
              Sanctuary
            </h1>
          </div>

          {/* Desktop Navigation — mirrors mobile order: Today, Notes, Community, [Explore, Insights], More */}
          <nav aria-label="Primary navigation" className="hidden md:flex flex-1 items-center gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('plan')}
              className={`px-3 py-2 rounded-md text-sm font-medium transition-colors flex items-center gap-2 ${
                activeTab === 'plan'
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              <CalendarCheck className="w-4 h-4" /> Today
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('home')}
              className={`px-3 py-2 rounded-md text-sm font-medium transition-colors flex items-center gap-2 ${
                activeTab === 'home'
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              <FileText className="w-4 h-4" /> Notes
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('community')}
              className={`px-3 py-2 rounded-md text-sm font-medium transition-colors flex items-center gap-2 ${
                activeTab === 'community'
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              <Users className="w-4 h-4" /> Community
            </button>

            {advancedViews && (
              <>
                <button
                  type="button"
                  onClick={() => setActiveTab('graph')}
                  className={`px-3 py-2 rounded-md text-sm font-medium transition-colors flex items-center gap-2 ${
                    activeTab === 'graph'
                      ? 'bg-primary/10 text-primary'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}
                >
                  <Compass className="w-4 h-4" /> Explore
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('insights')}
                  className={`px-3 py-2 rounded-md text-sm font-medium transition-colors flex items-center gap-2 ${
                    activeTab === 'insights'
                      ? 'bg-primary/10 text-primary'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}
                >
                  <LineChart className="w-4 h-4" /> Insights
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setActiveTab('more')}
              className={`px-3 py-2 rounded-md text-sm font-medium transition-colors flex items-center gap-2 ${
                isMoreActiveDesktop
                  ? 'bg-primary/10 text-primary'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground'
              }`}
            >
              <MoreHorizontal className="w-4 h-4" /> More
            </button>

            <div className="flex-1" />

            <button
              type="button"
              onClick={() => setActiveTab('write')}
              aria-label="New note"
              className="flex items-center gap-1.5 px-4 py-1.5 rounded-full text-sm font-bold transition-all bg-primary text-primary-foreground hover:bg-primary/90 shadow hover:scale-[1.03] active:scale-95 mr-2"
            >
              <Plus className="w-4 h-4" /> New
            </button>
          </nav>

          <div className="flex-1 md:hidden" />

          <div className="flex items-center gap-2">
            <SyncIndicator />
            <button
              type="button"
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
              className="p-2 rounded-full border border-border bg-muted/70 text-foreground hover:bg-muted transition-colors shrink-0 leading-none"
              title="Toggle Theme"
              aria-label="Toggle Theme"
            >
              {theme === 'dark' ? '🌙' : '☀️'}
            </button>
          </div>
        </div>
        </header>
      )}

      {/* Main Content Area: always full-width so desktop scrollbars sit flush at the window edge */}
      <main
        className={`flex-1 flex flex-col min-h-0 w-full bg-background ${
          isKeyboardVisible || hideHeader ? 'pb-0' : 'pb-20'
        } md:pb-0 relative`}
      >
        {children}
      </main>

      {/* Mobile Bottom Bar: Today | Notes | [+] New | Community | More */}
      <nav
        aria-label="Mobile navigation"
        className={`md:hidden fixed bottom-0 w-full border-t border-border bg-background/95 dark:bg-card/95 backdrop-blur-sm z-50 pb-[env(safe-area-inset-bottom)] transition-transform duration-300 ${
          isKeyboardVisible || hideHeader
            ? 'translate-y-full opacity-0 pointer-events-none'
            : 'translate-y-0 opacity-100'
        }`}
      >
        <div className="flex justify-around items-center h-16 px-1">
          <button
            type="button"
            onClick={() => setActiveTab('plan')}
            className={`flex flex-col items-center justify-center gap-1 py-1.5 flex-1 min-w-0 ${
              activeTab === 'plan'
                ? 'text-primary font-semibold'
                : 'text-foreground/75 hover:text-foreground'
            }`}
          >
            <CalendarCheck className="w-5 h-5 shrink-0" />
            <span className="text-[11px] font-medium leading-none">Today</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('home')}
            className={`flex flex-col items-center justify-center gap-1 py-1.5 flex-1 min-w-0 ${
              activeTab === 'home'
                ? 'text-primary font-semibold'
                : 'text-foreground/75 hover:text-foreground'
            }`}
          >
            <FileText className="w-5 h-5 shrink-0" />
            <span className="text-[11px] font-medium leading-none">Notes</span>
          </button>

          <div className="flex-1 flex justify-center">
            <button
              type="button"
              onClick={() => setActiveTab('write')}
              aria-label="New note"
              className="flex flex-col items-center justify-center gap-0.5 -mt-4 group"
            >
              <span className="flex items-center justify-center w-11 h-11 rounded-full bg-primary text-primary-foreground shadow-lg shadow-primary/30 group-hover:bg-primary/90 group-hover:scale-105 transition-transform active:scale-95">
                <Plus className="w-6 h-6" />
              </span>
              <span className="text-[10px] font-bold text-primary leading-none">New</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setActiveTab('community')}
            className={`flex flex-col items-center justify-center gap-1 py-1.5 flex-1 min-w-0 ${
              activeTab === 'community'
                ? 'text-primary font-semibold'
                : 'text-foreground/75 hover:text-foreground'
            }`}
          >
            <Users className="w-5 h-5 shrink-0" />
            <span className="text-[11px] font-medium leading-none">Community</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('more')}
            className={`flex flex-col items-center justify-center gap-1 py-1.5 flex-1 min-w-0 ${
              isMoreActiveMobile
                ? 'text-primary font-semibold'
                : 'text-foreground/75 hover:text-foreground'
            }`}
          >
            <MoreHorizontal className="w-5 h-5 shrink-0" />
            <span className="text-[11px] font-medium leading-none">More</span>
          </button>
        </div>
      </nav>
    </div>
  );
}
