import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ThemeProvider } from './components/theme-provider.tsx'

// Register Service Worker with periodic checks & non-blocking update prompt
import { registerSW } from 'virtual:pwa-register'
import { initPwaUpdates } from './lib/pwaUpdates'
initPwaUpdates(registerSW)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider defaultTheme="system" storageKey="sanctuary-ui-theme">
      <App />
    </ThemeProvider>
  </StrictMode>,
)
