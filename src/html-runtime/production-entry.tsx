import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { isProductionWorkspaceUrl, productionAuthenticationDestination } from './production-workspace';
import { fc12WorkspacePath, isFc12StagingLocation, readFc12StagingConfig } from './fc12-staging';
import { applyThemePreference, readThemePreference } from '../design-system/theme';
import '../index.css';

applyThemePreference(readThemePreference(), false);

const root = document.getElementById('root')!;
const here = new URL(location.href);

async function mountReactWorkspace() {
  const [{default:App},{ErrorBoundary}]=await Promise.all([import('../App'),import('../ErrorBoundary')]);
  createRoot(root).render(<StrictMode><ErrorBoundary><App /></ErrorBoundary></StrictMode>);
}

async function mountApprovedWelcome() {
  document.title = 'SpendReserve';
  root.innerHTML = '<div class="y5-shell" id="y5-shell" data-theme="light"><div class="app" id="y5-app" data-page="welcome"></div></div>';
  await import('./authentication-runtime');
}

function registerSpendReserveWorker() {
  if (!('serviceWorker' in navigator)) return;
  const register = async () => {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations
      .filter(registration => /\/SpendReserve\/(?:app\/)?dashboard-sw\.js(?:$|\?)/.test(
        registration.active?.scriptURL || registration.installing?.scriptURL || registration.waiting?.scriptURL || ''))
      .map(registration => registration.unregister()));
    await navigator.serviceWorker.register('./sw.js?v=4', { scope: './', updateViaCache: 'none' });
  };
  const run = () => { void register().catch(() => {}); };
  if (document.readyState === 'complete') run();
  else window.addEventListener('load', run, { once: true });
}

function rememberFamilyInvitation() {
  if (import.meta.env.VITE_FAMILY_ACCESS_ENABLED !== 'true' &&
      !(import.meta.env.MODE === 'production-rollout' && import.meta.env.VITE_WORKSPACE_CANDIDATE === 'true')) return;
  const invite = here.searchParams.get('family_invite');
  if (!invite || !/^[a-f0-9]{64}$/.test(invite)) return;
  try {
    sessionStorage.setItem('fc12-native-invitation', invite);
    here.searchParams.delete('family_invite');
    history.replaceState(history.state, '', here);
  } catch {
    // An unavailable session store should not interrupt sign-in.
  }
}

async function start() {
  if (import.meta.env.MODE === 'fc12-staging') {
    try {
      const config = readFc12StagingConfig(import.meta.env);
      if (isFc12StagingLocation(here, config.origin)) {
        rememberFamilyInvitation();
        if (here.pathname === '/') {
          const native = new URL(fc12WorkspacePath, here.origin);
          native.search = here.search;
          native.hash = here.hash;
          location.replace(native.href);
        } else {
          await mountApprovedWelcome();
        }
        return;
      }
    } catch (error) {
      console.error('FC12 staging could not start.', error);
    }
    root.textContent = 'This FC12 staging build is restricted to its configured origin.';
    return;
  }
  if (import.meta.env.MODE === 'fc12-isolated') {
    if (here.origin !== 'http://127.0.0.1:55130' || here.pathname !== '/') {
      root.textContent = 'This FC12 rehearsal is restricted to its local test origin.';
      return;
    }
    await mountReactWorkspace();
    return;
  }
  if (!isProductionWorkspaceUrl(here)) {
    root.textContent = 'This build is configured for the SpendReserve production site.';
    return;
  }
  registerSpendReserveWorker();
  if (import.meta.env.VITE_WORKSPACE_CANDIDATE !== 'true' || here.searchParams.get('workspace') === 'legacy') {
    await mountReactWorkspace();
    return;
  }
  rememberFamilyInvitation();
  const authDestination = productionAuthenticationDestination(here);
  if (authDestination && (here.hash || here.searchParams.has('code') || here.searchParams.has('error') || here.searchParams.has('error_code') || here.searchParams.has('type'))) {
    location.replace(authDestination.href);
    return;
  }
  await mountApprovedWelcome();
}

void start();
