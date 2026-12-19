import { useState, useEffect } from "react"
import { BookOpen, CalendarCheck, Home, Settings, PenSquare, Users, Network, LineChart } from "lucide-react"
import { useTheme } from "../theme-provider"
import { SyncIndicator } from "../common/SyncIndicator"

export function AppShell({ 
  children,
  activeTab = "plan",
  setActiveTab = () => {} 
}: { 
  children: React.ReactNode, 
  activeTab?: string, 
  setActiveTab?: (tab: string) => void 
}) {
  const { theme, setTheme } = useTheme()
  const [isKeyboardVisible, setIsKeyboardVisible] = useState(false)

  useEffect(() => {
    const handleFocus = () => {
      const activeEl = document.activeElement;
      if (activeEl && (
        activeEl.tagName === 'INPUT' || 
        activeEl.tagName === 'TEXTAREA' || 
        (activeEl as HTMLElement).contentEditable === 'true'
      )) {
        setIsKeyboardVisible(true);
      }
    };

    const handleBlur = () => {
      // Small timeout to prevent flicker when moving between inputs
      setTimeout(() => {
        const activeEl = document.activeElement;
        if (!(activeEl && (
          activeEl.tagName === 'INPUT' || 
          activeEl.tagName === 'TEXTAREA' || 
          (activeEl as HTMLElement).contentEditable === 'true'
        ))) {
          setIsKeyboardVisible(false);
        }
      }, 100);
    };

    document.addEventListener('focusin', handleFocus);
    document.addEventListener('focusout', handleBlur);

    if (!window.visualViewport) {
      return () => {
        document.removeEventListener('focusin', handleFocus);
        document.removeEventListener('focusout', handleBlur);
      };
    }

    const handleResize = () => {
      const isVisible = window.visualViewport!.height < window.innerHeight * 0.85
      if (isVisible) setIsKeyboardVisible(true);
    }

    window.visualViewport.addEventListener('resize', handleResize)
    return () => {
      document.removeEventListener('focusin', handleFocus);
      document.removeEventListener('focusout', handleBlur);
      window.visualViewport?.removeEventListener('resize', handleResize);
    }
  }, [])

  return (
    <div className="flex flex-col h-[100dvh] overflow-hidden bg-background text-foreground">
      {/* Top Navbar: near-opaque background with subtle blur, high-contrast controls, and iOS safe-area top inset */}
      <header className="shrink-0 sticky top-0 z-40 border-b border-border bg-background/95 dark:bg-card/95 backdrop-blur-sm shadow-sm pt-[env(safe-area-inset-top)]">
        <div className="flex h-14 items-center gap-3 px-4 md:px-6">
          <div className="flex items-center gap-2 mr-2 md:mr-6 text-foreground">
            <BookOpen className="w-6 h-6 text-primary shrink-0" />
            <h1 className="font-bold text-lg tracking-tight text-foreground hidden sm:block">SanctuaryNotes</h1>
            <h1 className="font-bold text-lg tracking-tight text-foreground sm:hidden">Sanctuary</h1>
          </div>
          
          {/* Desktop Navigation */}
          <nav className="hidden md:flex flex-1 items-center gap-1">
            <button 
              onClick={() => setActiveTab('plan')}
              className={`px-3 py-2 rounded-md text-sm font-medium transition-colors flex items-center gap-2 ${activeTab === 'plan' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
            >
              <CalendarCheck className="w-4 h-4" /> Plan
            </button>
            <button 
              onClick={() => setActiveTab('home')}
              className={`px-3 py-2 rounded-md text-sm font-medium transition-colors flex items-center gap-2 ${activeTab === 'home' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
            >
              <Home className="w-4 h-4" /> Library
            </button>
            <button 
              onClick={() => setActiveTab('graph')}
              className={`px-3 py-2 rounded-md text-sm font-medium transition-colors flex items-center gap-2 ${activeTab === 'graph' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
            >
              <Network className="w-4 h-4" /> Graph
            </button>
            <button 
              onClick={() => setActiveTab('community')}
              className={`px-3 py-2 rounded-md text-sm font-medium transition-colors flex items-center gap-2 ${activeTab === 'community' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
            >
              <Users className="w-4 h-4" /> Community
            </button>
            <button 
              onClick={() => setActiveTab('insights')}
              className={`px-3 py-2 rounded-md text-sm font-medium transition-colors flex items-center gap-2 ${activeTab === 'insights' ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted hover:text-foreground'}`}
            >
              <LineChart className="w-4 h-4" /> Insights
            </button>
            
            <div className="flex-1" />
            
            <button 
              onClick={() => setActiveTab('write')}
              className="flex items-center gap-2 px-4 py-1.5 rounded-full text-sm font-bold transition-all bg-primary text-primary-foreground hover:bg-primary/90 shadow hover:scale-[1.03] active:scale-95 mr-2"
            >
              <PenSquare className="w-4 h-4" /> Write
            </button>
          </nav>

          <div className="flex-1 md:hidden" />
          
          <div className="flex items-center gap-2">
            <SyncIndicator />
            <button
              onClick={() => setActiveTab('settings')}
              className={`p-2 rounded-full border transition-colors shrink-0 ${
                activeTab === 'settings'
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-muted/70 text-foreground border-border hover:bg-muted'
              }`}
              title="Settings"
              aria-label="Settings"
            >
              <Settings className="w-4 h-4" />
            </button>
            <button 
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              className="p-2 rounded-full border border-border bg-muted/70 text-foreground hover:bg-muted transition-colors shrink-0 leading-none"
              title="Toggle Theme"
            >
              {theme === "dark" ? "🌙" : "☀️"}
            </button>
          </div>
        </div>
      </header>
      
      {/* Main Content Area */}
      <main className={`flex-1 flex flex-col min-h-0 bg-muted/20 ${isKeyboardVisible ? 'pb-0' : 'pb-20'} ${activeTab === 'graph' ? 'md:pb-0' : 'md:pb-6 max-w-[1440px] mx-auto md:mt-4 md:px-6 lg:px-8'} relative w-full`}>
        {children}
      </main>

      {/* Bottom Bar for Mobile (Settings lives in top header to avoid crowding) */}
      <nav className={`md:hidden fixed bottom-0 w-full border-t border-border bg-background/95 dark:bg-card/95 backdrop-blur-sm z-50 pb-[env(safe-area-inset-bottom)] transition-transform duration-300 ${isKeyboardVisible ? 'translate-y-full opacity-0 pointer-events-none' : 'translate-y-0 opacity-100'}`}>
        <div className="flex justify-around items-center h-16">
          <button 
            onClick={() => setActiveTab('plan')}
            className={`flex flex-col items-center gap-1 p-2 flex-1 ${activeTab === 'plan' ? 'text-primary font-semibold' : 'text-foreground/75 hover:text-foreground'}`}
          >
            <CalendarCheck className="w-5 h-5" />
            <span className="text-[10px] font-medium">Plan</span>
          </button>

          <button 
            onClick={() => setActiveTab('home')}
            className={`flex flex-col items-center gap-1 p-2 flex-1 ${activeTab === 'home' ? 'text-primary font-semibold' : 'text-foreground/75 hover:text-foreground'}`}
          >
            <Home className="w-5 h-5" />
            <span className="text-[10px] font-medium">Library</span>
          </button>

          <div className="flex-1 flex justify-center">
            <button 
              onClick={() => setActiveTab('write')}
              aria-label="New Note"
              className="flex flex-col flex-none items-center justify-center p-3 rounded-full bg-primary text-primary-foreground -mt-6 shadow-lg shadow-primary/30 hover:bg-primary/90 hover:scale-105 transition-transform active:scale-95"
            >
              <PenSquare className="w-6 h-6" />
            </button>
          </div>

          <button 
            onClick={() => setActiveTab('community')}
            className={`flex flex-col items-center gap-1 p-2 flex-1 ${activeTab === 'community' ? 'text-primary font-semibold' : 'text-foreground/75 hover:text-foreground'}`}
          >
            <Users className="w-5 h-5" />
            <span className="text-[10px] font-medium hidden sm:block">Community</span>
            <span className="text-[10px] font-medium sm:hidden">Comm.</span>
          </button>

          <button 
            onClick={() => setActiveTab('insights')}
            className={`flex flex-col items-center gap-1 p-2 flex-1 ${activeTab === 'insights' ? 'text-primary font-semibold' : 'text-foreground/75 hover:text-foreground'}`}
          >
            <LineChart className="w-5 h-5" />
            <span className="text-[10px] font-medium hidden sm:block">Insights</span>
            <span className="text-[10px] font-medium sm:hidden">Stats</span>
          </button>

          <button 
            onClick={() => setActiveTab('graph')}
            className={`flex flex-col items-center gap-1 p-2 flex-1 ${activeTab === 'graph' ? 'text-primary font-semibold' : 'text-foreground/75 hover:text-foreground'}`}
          >
            <Network className="w-5 h-5" />
            <span className="text-[10px] font-medium">Graph</span>
          </button>
        </div>
      </nav>
    </div>
  )
}
