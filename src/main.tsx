import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import RedesignedApp from './redesigned-ui/RedesignedApp.tsx';
import { applyThemePreference, readThemePreference } from './design-system/theme';

applyThemePreference(readThemePreference(), false);

// THE UI IS STORED IN THE BROWSER, ON PURPOSE.
// public/sw.js caches the app shell so a later open - with no wifi, no data,
// or a dead tab - paints the same interface instead of a blank page, and the
// ledger keeps running on local storage until the connection returns.
// Navigations are network-first inside the worker, so a fresh deploy is still
// picked up straight away. Development never registers it: the dev server
// must never be answered from a cache, and any stale worker is dropped.
try {
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    if (import.meta.env.PROD) {
      function registerSpendReserveWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.getRegistrations().then(async (registrations) => {
      await Promise.all(registrations
        .filter((registration) => /\/SpendReserve\/(?:app\/)?dashboard-sw\.js(?:$|\?)/.test(registration.active?.scriptURL || registration.installing?.scriptURL || registration.waiting?.scriptURL || ''))
        .map((registration) => registration.unregister()));
      await navigator.serviceWorker.register('./sw.js?v=4', { scope: './', updateViaCache: 'none' });
    }).catch(() => {});
  }, { once: true });
}
    } else {
      navigator.serviceWorker.getRegistrations?.().then((registrations) =>
        Promise.all(registrations.map((r) => r.unregister()))
      ).catch(() => {});
    }
  }
} catch (e) {}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RedesignedApp />
  </StrictMode>,
);
