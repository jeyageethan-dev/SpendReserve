import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { isProductionWorkspaceUrl, productionAuthenticationDestination } from './production-workspace';
import '../index.css';

const root = document.getElementById('root')!;
const here = new URL(location.href);

async function mountLegacy() {
  const [{default:App},{ErrorBoundary}]=await Promise.all([import('../App'),import('../ErrorBoundary')]);
  createRoot(root).render(<StrictMode><ErrorBoundary><App /></ErrorBoundary></StrictMode>);
}

async function mountApprovedWelcome() {
  document.title = 'SpendDesk';
  const prepaint = root.querySelector('.fc12-prepaint');
  root.innerHTML = '<div class="y5-shell" id="y5-shell" data-theme="light"><div class="app" id="y5-app" data-page="welcome"></div></div>' +
    (prepaint ? prepaint.outerHTML : '');
  await import('./authentication-runtime');
  root.querySelector('.fc12-prepaint')?.remove();
}

async function start() {
  if (!isProductionWorkspaceUrl(here)) {
    // The production entry can still be requested by Vite when a local user
    // opens /app/ directly. Never render the production-only error screen in
    // development; send the browser to the local authenticated stage instead.
    const isLocalHost = here.hostname === 'localhost' || here.hostname === '127.0.0.1' || here.hostname === '[::1]';
    if (isLocalHost) {
      const localAuth = new URL('../authentication.html', here);
      localAuth.searchParams.set('stage', 'auth');
      localAuth.searchParams.set('draft', '1');
      localAuth.searchParams.set('page', 'signin');
      location.replace(localAuth.href);
      return;
    }
    root.textContent = 'This build is configured for the SpendReserve production site.';
    return;
  }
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
  const isAuthReturn = here.searchParams.get('stage') === 'auth' ||
    here.searchParams.has('code') || here.searchParams.has('error') ||
    here.searchParams.has('error_code') || here.searchParams.has('type') ||
    Boolean(here.hash);
  // OAuth callbacks must be handled by the stage auth runtime before the
  // application shell mounts. Otherwise the shell and PKCE exchange race and
  // the page visibly flickers back to sign-in.
  if (isAuthReturn) {
    await mountApprovedWelcome();
    return;
  }
  if (import.meta.env.VITE_WORKSPACE_CANDIDATE !== 'true' || here.searchParams.get('workspace') === 'legacy') {
    await mountLegacy();
    return;
  }
  const authDestination = productionAuthenticationDestination(here);
  if (authDestination && (here.hash || here.searchParams.has('code') || here.searchParams.has('error') || here.searchParams.has('error_code') || here.searchParams.has('type'))) {
    location.replace(authDestination.href);
    return;
  }
  // No callback/stage marker means this is a normal application visit.
  // Mount the real React shell directly. Routing every normal visit through the
  // native auth runtime caused a session -> enterStageShell -> auth-runtime loop
  // and the repeated welcome/splash flicker.
  await mountLegacy();
}

void start();
