import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Capacitor } from '@capacitor/core';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

if (Capacitor.isNativePlatform()) {
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    void navigator.serviceWorker
      .getRegistrations()
      .then(async (regs) => {
        const hadController = Boolean(navigator.serviceWorker.controller);
        await Promise.all(regs.map((r) => r.unregister().catch(() => false)));
        if (typeof caches !== 'undefined') {
          const keys = await caches.keys().catch(() => []);
          await Promise.all(keys.map((k) => caches.delete(k).catch(() => false)));
        }
        if ((regs.length > 0 || hadController) && !sessionStorage.getItem('chatmeet_sw_purged')) {
          sessionStorage.setItem('chatmeet_sw_purged', '1');
          window.location.reload();
        }
      })
      .catch(() => {});
  }
} else {
  registerSW({ immediate: true });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
