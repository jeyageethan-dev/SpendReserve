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
  root.innerHTML = '<div class="y5-shell" id="y5-shell" data-theme="light"><div class="app" id="y5-app" data-page="welcome"></div></div>';
  await import('./authentication-runtime');
}

async function start() {
  if (!isProductionWorkspaceUrl(here)) {
    root.textContent = 'This build is configured for the SpendDesk production site.';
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
  if (import.meta.env.VITE_WORKSPACE_CANDIDATE !== 'true' || here.searchParams.get('workspace') === 'legacy') {
    await mountLegacy();
    return;
  }
  const authDestination = productionAuthenticationDestination(here);
  if (authDestination && (here.hash || here.searchParams.has('code') || here.searchParams.has('error') || here.searchParams.has('error_code') || here.searchParams.has('type'))) {
    location.replace(authDestination.href);
    return;
  }
  await mountApprovedWelcome();
}

void start();
