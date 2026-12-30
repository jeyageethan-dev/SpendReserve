import { clearSignatureToast } from './signature-toast';
import { finishModalExit } from './interaction-motion';
import './settings-refinements.css';
import { SpendDeskApplicationEngine } from './application-engine';
import { completedPageFor, decorateCompletedNavigation, navigateCompletedPreview, navigateToAuthentication, openContextualTransactionAdd } from './cumulative-preview';
import { applyThemePreference, readThemePreference, resolveTheme } from '../design-system/theme';
import type { ThemePreference } from '../design-system/tokens';
import { renderDashboardHeader, renderDashboardSidebar } from './shared-dashboard-header';
import { installContextualAddMenu, transactionAddItems } from './shared-contextual-add';
import { closeSharedHeaderPopovers, installSharedNativePrecision, openRecordsCalendar, openSharedAccountMenu, openSharedSignOutConfirmation, showSharedToast } from './shared-native-ui';
import type { VerifiedSignInMethod, DateFormat } from './stage-settings-access';
import type { CategoryDef } from '../lib/storage';
import { smartWalletOverview, type SmartWallet } from '../lib/smartWallets';
import { getSupabase } from '../lib/supabase';
import { getNativePushStatus, subscribeToNativePush, unsubscribeNativePush, type NativePushStatus } from '../lib/webPush';

type SourceCategory = { id: string | number; name: string; type?: string; used?: number; icon?: string };
type SourceSnapshot = { method?: VerifiedSignInMethod; dateFormat?: DateFormat; profileDraft?: {avatar:string|null;busy:boolean}; profile: { name: string; email: string; avatar: string | null }; appearance: 'System' | 'Light' | 'Dark'; currency: string; categories: SourceCategory[]; wallets?: SmartWallet[]; page: string; dialog?: string; filter?: string; selected?: string | number };
type SettingsBridge = {
  root: HTMLElement;
  showOverview:()=>void;
  restorePage:(key:string)=>void;
  snapshot: () => SourceSnapshot;
  setData: (data: Partial<SourceSnapshot>) => void;
  setDevice: (device: 'Desktop' | 'Tablet' | 'Mobile') => void;
  setTheme: (theme: 'Light' | 'Dark') => void;
};

declare global { interface Window { __spendDeskSettingsC1?: SettingsBridge } }

const sourceAppearance = (preference: ThemePreference): SourceSnapshot['appearance'] => preference === 'system' ? 'System' : preference === 'dark' ? 'Dark' : 'Light';
const preferenceFor = (appearance: SourceSnapshot['appearance']): ThemePreference => appearance === 'System' ? 'system' : appearance === 'Dark' ? 'dark' : 'light';
const sourceDevice = (): 'Desktop' | 'Tablet' | 'Mobile' => window.innerWidth <= 620 ? 'Mobile' : window.innerWidth < 900 ? 'Tablet' : 'Desktop';
const sourceIcon = (category: CategoryDef): string => /food|groc/i.test(category.name) ? 'food' : /transport|car/i.test(category.name) ? 'car' : /shop/i.test(category.name) ? 'bag' : /bill|utilit/i.test(category.name) ? 'bolt' : /health/i.test(category.name) ? 'health' : /salary|income/i.test(category.name) ? 'wallet' : /freelance/i.test(category.name) ? 'brief' : 'category';
const toSourceCategories = (categories: CategoryDef[]): SourceCategory[] => categories.map((category, index) => ({ id: category.id || String(index + 1), name: category.name, type: category.type || (category.id==='cat-salary'||/salary|income|freelance/i.test(category.name) ? 'Income' : 'Expense'), used: 0, icon: sourceIcon(category) }));
const toCategories = (categories: SourceCategory[]): CategoryDef[] => categories.map((category, index) => ({ id: String(category.id || index + 1), name: category.name.trim(), iconName: category.icon || 'Folder', color: undefined, type: category.type==='Income'?'Income':'Expense' }));

function installSettingsBottomNavigation(root: HTMLElement): void {
  const main = root.querySelector<HTMLElement>('.app > .main');
  if (!main || main.querySelector('.sd-settings-bottom')) return;
  main.insertAdjacentHTML('beforeend', `<nav class="bottom sd-settings-bottom" aria-label="Primary navigation">
    <button type="button" data-page="Dashboard"><span>⌘</span><small>Home</small></button>
    <button type="button" data-page="Records"><span>☰</span><small>Records</small></button>
    <button type="button" data-sd-settings-add aria-label="Add transaction"><span>＋</span><small>Add</small></button>
    <button type="button" data-page="Lend & Borrow"><span>⇄</span><small>Lending</small></button>
    <button type="button" data-page="Analytics"><span>▥</span><small>Analytics</small></button>
  </nav>`);
}

export type SettingsRuntimeOptions = {
  engine?: SpendDeskApplicationEngine;
  persistentShell?: boolean;
  stageMode?: boolean;
  signInMethod?: VerifiedSignInMethod;
  dateFormat?: DateFormat;
  onContextualAdd?: (action: 'cash-in' | 'expense' | 'bank-sms') => void;
};
export type SettingsRuntimeHandle = { dispose(): void; update(): void };

export async function mountSettingsRuntime(options: SettingsRuntimeOptions = {}): Promise<SettingsRuntimeHandle> {
  const bridge = window.__spendDeskSettingsC1;
  if (!bridge) throw new Error('Settings C1 source bridge was not installed.');
  const root = bridge.root;
  const engine = options.engine ?? new SpendDeskApplicationEngine('settings');
  const ownsEngine = !options.engine;
  if (ownsEngine) await engine.initialize();
  const abort = new AbortController();
  let nativePushStatus: NativePushStatus | null = null;

  const syncNativePushCard = async (refresh = false) => {
    if (bridge.snapshot().page !== 'settings') return;
    const main = root.querySelector<HTMLElement>('.app > .main > main');
    if (!main) return;
    let card = main.querySelector<HTMLElement>('[data-sd-native-push-card]');
    if (!card) {
      card = document.createElement('div');
      card.dataset.sdNativePushCard = 'true';
      card.className = 'group';
      card.style.marginTop = '10px';
      card.innerHTML = `<button type="button" class="entry" data-sd-native-push>
        <span aria-hidden="true" style="font-size:18px">🔔</span>
        <span class="grow"><strong>Native notifications</strong><span class="muted" data-sd-native-push-copy style="display:block">Checking this device…</span></span>
        <span class="muted" data-sd-native-push-state>›</span>
      </button>`;
      main.append(card);
    }
    if (!refresh && card.dataset.statusRequested) return;
    card.dataset.statusRequested = 'true';
    const result = await getNativePushStatus().catch(() => null);
    if (!card.isConnected || abort.signal.aborted) return;
    nativePushStatus = result;
    const copy = card.querySelector<HTMLElement>('[data-sd-native-push-copy]');
    const state = card.querySelector<HTMLElement>('[data-sd-native-push-state]');
    if (!nativePushStatus?.supported) {
      if (copy) copy.textContent = 'Not supported in this browser';
      if (state) state.textContent = '—';
    } else if (!nativePushStatus.configured) {
      if (copy) copy.textContent = 'Push service is being configured';
      if (state) state.textContent = '—';
    } else if (nativePushStatus.subscribed) {
      if (copy) copy.textContent = 'Enabled on this device';
      if (state) state.textContent = 'On';
    } else {
      if (copy) copy.textContent = 'Enable transaction and reminder alerts';
      if (state) state.textContent = '›';
    }
  };

  const refineSettingsUi = () => {
    const main = root.querySelector<HTMLElement>('.app > .main > main');
    if (!main) return;
    const page = bridge.snapshot().page;

    // Keep all notification controls in Preferences instead of appending the
    // card after the footer. This makes the setting discoverable and keeps the
    // Settings page ordered like a native settings screen.
    if (page === 'settings') {
      const notificationCard = main.querySelector<HTMLElement>('[data-sd-native-push-card]');
      const labels = [...main.querySelectorAll<HTMLElement>(':scope > .label')];
      const dataLabel = labels.find(label => label.textContent?.trim() === 'Data');
      if (notificationCard) {
        let notificationLabel = main.querySelector<HTMLElement>('[data-sd-notification-label]');
        if (!notificationLabel) {
          notificationLabel = document.createElement('div');
          notificationLabel.className = 'label';
          notificationLabel.dataset.sdNotificationLabel = 'true';
          notificationLabel.textContent = 'Notifications';
        }
        if (dataLabel) {
          if (notificationCard.nextElementSibling !== dataLabel || notificationLabel.nextElementSibling !== notificationCard)
            dataLabel.before(notificationLabel, notificationCard);
        } else if (main.firstElementChild !== notificationLabel || notificationLabel.nextElementSibling !== notificationCard) {
          main.prepend(notificationLabel, notificationCard);
        }
      }

      const importRow = [...main.querySelectorAll<HTMLElement>('.entry')]
        .find(row => row.textContent?.trim().startsWith('Import & export'));
      if (importRow) {
        const text = importRow.querySelector('.grow, span');
        if (text) text.childNodes.forEach(node => { if (node.nodeType === Node.TEXT_NODE && node.textContent?.includes('Import & export')) node.textContent = 'Backup & restore'; });
      }

      // Destructive cleanup is intentionally below sign-out and requires the
      // existing RESET confirmation dialog. It only clears local workspace
      // data, never the account or cloud backups.
      if (!main.querySelector('[data-sd-settings-clear]')) {
        const signout = [...main.querySelectorAll<HTMLElement>('.group')]
          .find(group => group.querySelector('[data-a="signout"]'));
        if (signout) {
          const label = document.createElement('div');
          label.className = 'label';
          label.textContent = 'Privacy';
          const group = document.createElement('div');
          group.className = 'group';
          group.innerHTML = `<button type="button" class="entry danger" data-sd-settings-clear>
            <span><strong>Delete all local data</strong><small>Remove this device's records and preferences</small></span><span aria-hidden="true">›</span>
          </button>`;
          signout.after(label, group);
        }
      }
    }

    if (page === 'data') {
      const title = main.querySelector('h1');
      if (title && title.textContent !== 'Backup & restore') title.textContent = 'Backup & restore';
      const rows = [...main.querySelectorAll<HTMLElement>('.entry')];
      const exportRow = rows.find(row => row.textContent?.includes('Export data'));
      const importRow = rows.find(row => row.textContent?.includes('Import data'));
      if (exportRow) {
        exportRow.innerHTML = exportRow.innerHTML.replace('Export data', 'Create backup').replace('Download an encrypted ledger backup', 'Download a secure copy of your records');
      }
      if (importRow) {
        importRow.innerHTML = importRow.innerHTML.replace('Import data', 'Restore backup').replace('Restore from a backup file', 'Replace your records from a backup file');
      }
    }
  };

  const openClearDataDialog = () => {
    const app = root.querySelector<HTMLElement>('.app');
    if (!app || app.querySelector('.sd-clear-data-overlay')) return;
    const trigger = root.querySelector<HTMLElement>('[data-sd-clear-data]');
    const layer = document.createElement('div');
    layer.className = 'overlay sd-clear-data-overlay';
    layer.setAttribute('role', 'presentation');
    layer.innerHTML = `<div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="sd-clear-title">
      <h3 id="sd-clear-title">Clear all local data?</h3>
      <ul class="sd-clear-points">
        <li>Removes local transactions, lending records, budget, and custom categories</li>
        <li>Cloud backups and other accounts are not affected</li>
        <li>Type <strong>RESET</strong> below to confirm</li>
      </ul>
      <div class="field" style="border:0;padding:0 0 12px">
        <label for="sd-clear-input">Confirmation</label>
        <input id="sd-clear-input" type="text" placeholder="Type RESET" autocomplete="off" />
      </div>
      <div class="actions">
        <button type="button" class="btn" data-sd-clear-cancel>Cancel</button>
        <button type="button" class="btn red" data-sd-clear-confirm disabled>Delete local data</button>
      </div>
    </div>`;
    let closing=false;
    const close = (animated=true) => {
      if(closing)return;closing=true;
      document.removeEventListener('keydown', onKey, true);
      const finish=()=>{layer.remove();if(trigger?.isConnected)trigger.focus({preventScroll:true});};
      if(animated&&options.persistentShell)finishModalExit(layer,finish);else finish();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); }
    };
    const input = layer.querySelector<HTMLInputElement>('#sd-clear-input')!;
    const confirmBtn = layer.querySelector<HTMLButtonElement>('[data-sd-clear-confirm]')!;
    input.addEventListener('input', () => {
      confirmBtn.disabled = input.value.trim().toUpperCase() !== 'RESET';
    });
    layer.addEventListener('click', async event => {
      const target = event.target as HTMLElement;
      if (target === layer || target.closest('[data-sd-clear-cancel]')) { close(); return; }
      if (target.closest('[data-sd-clear-confirm]') && !confirmBtn.disabled) {
        confirmBtn.disabled = true;
        clearSignatureToast();
        await engine.workspace.clearLocalData();
        close(false);
        project();
        syncChrome();
        showSharedToast(root, 'Local workspace data cleared');
      }
    });
    document.addEventListener('keydown', onKey, true);
    app.append(layer);
    input.focus({ preventScroll: true });
  };

  let writing = false;
  const syncChrome = () => {
    const app = root.querySelector<HTMLElement>('.app');
    if (!app) return;
    const header = app.querySelector<HTMLElement>(':scope > .main > header');
    // The root Settings screen uses the shared Dashboard header. Source-owned
    // subpages (Profile, Appearance, Categories, etc.) keep their original
    // header because it carries the approved Back action and page title.
    if (bridge.snapshot().page === 'settings') {
      if (header) header.classList.add('header');
      renderDashboardHeader(root, 'Settings'); renderDashboardSidebar(root, 'Settings');
    }
    const main = app.querySelector<HTMLElement>(':scope > .main > main');
    if (bridge.snapshot().page === 'privacy' && main && !main.dataset.sdPrivacyRefined) {
      main.dataset.sdPrivacyRefined = 'true';
      const suffix = options.stageMode ? '' : '?from=settings';
      const external = options.stageMode ? ' target="_blank" rel="noopener noreferrer"' : '';
      main.innerHTML = `<h1>Data &amp; privacy</h1>
        <div class="label">Your data</div>
        <div class="group sd-privacy-actions">
          <button type="button" class="entry" data-a="go:data"><span><strong>Backup &amp; restore</strong><small>Export or import a copy of your records</small></span><span aria-hidden="true">›</span></button>
          <button type="button" class="entry danger" data-sd-clear-data><span><strong>Clear all data</strong><small>Remove this device’s financial records and preferences</small></span><span aria-hidden="true">›</span></button>
        </div>
        <div class="label">Connected services</div>
        <div class="group sd-privacy-actions">
          <button type="button" class="entry" data-a="go:integrations"><span><strong>Integrations</strong><small>Google Sheets, Drive and Telegram</small></span><span aria-hidden="true">›</span></button>
        </div>
        <div class="label">Legal</div>
        <div class="group" data-sd-legal>
          <a class="entry" href="/terms.html${suffix}"${external}>Terms of Service</a>
          <a class="entry" href="/privacy.html${suffix}"${external}>Privacy Policy</a>
        </div>
        <p class="privacy sd-privacy-note"><span aria-hidden="true">✓</span><span>Your data stays in your personal workspace. Clearing data requires confirmation.</span></p>`;
    }
    void syncNativePushCard();
    refineSettingsUi();
    const catDialog=root.querySelector<HTMLElement>('.dialog[aria-label="New category"]');
    if(catDialog&&!catDialog.classList.contains('sd-category-dialog')){catDialog.classList.add('sd-category-dialog');if(innerWidth>620){catDialog.style.setProperty('width','360px','important');catDialog.style.setProperty('max-width','360px','important');catDialog.style.setProperty('min-width','0','important');}const name=catDialog.querySelector<HTMLInputElement>('#scname');if(name)name.placeholder='Enter category name';const add=catDialog.querySelector('[data-a="save"]');if(add)add.textContent='Add category';const typeLabel=Array.from(catDialog.querySelectorAll<HTMLElement>('.muted')).find(n=>n.textContent==='Category type');if(typeLabel?.nextElementSibling){const typeValue=typeLabel.nextElementSibling;const row=document.createElement('div');row.className='sd-category-type';typeLabel.before(row);row.append(typeLabel,typeValue);}}
    installSettingsBottomNavigation(root);
    decorateCompletedNavigation(root);
  };
  const project = () => {
    const state = engine.store.getState();
    const preference = readThemePreference();
    bridge.setData({
      ...(options.stageMode?{method:options.signInMethod||'Unknown',dateFormat:options.dateFormat||'DD/MM/YYYY'}:{}),
      profile: state.workspace?.profile || { name: 'My Wallet', email: '', avatar: null },
      appearance: sourceAppearance(preference),
      currency: state.settings.currency || 'LKR',
      wallets: smartWalletOverview(state.workspace?.transactions || []),
      categories: toSourceCategories(state.workspace?.categories || []).map(category=>({...category,used:state.workspace?.transactions.filter(tx=>tx.category.trim().toLowerCase()===category.name.trim().toLowerCase()).length||0})),
    });
    bridge.setTheme(resolveTheme(preference) === 'dark' ? 'Dark' : 'Light');
    bridge.setDevice(sourceDevice());
  };
  project(); syncChrome(); installSharedNativePrecision(root);

  const persistSourceSettings = () => {
    if (writing) return;
    const source = bridge.snapshot();
    const preference = preferenceFor(source.appearance);
    const state = engine.store.getState();
    if (readThemePreference() !== preference) {
      applyThemePreference(preference);
      engine.settings.setAppearance(preference);
      bridge.setTheme(resolveTheme(preference) === 'dark' ? 'Dark' : 'Light');
    }
    if (options.stageMode) { syncChrome(); return; }
    if (source.currency && source.currency !== state.settings.currency) engine.settings.setCurrency(source.currency);
    const profile = state.workspace?.profile;
    if (profile && (source.profile.name !== profile.name || source.profile.email !== profile.email || source.profile.avatar !== profile.avatar)) engine.settings.updateProfile(source.profile);
    const categories = toCategories(source.categories);
    if (categories.length && JSON.stringify(categories) !== JSON.stringify(state.workspace?.categories || [])) engine.settings.updateCategories(categories);
    syncChrome();
  };

  const mutationObserver = new MutationObserver(() => {
    mutationObserver.disconnect();
    try { syncChrome(); }
    finally {
      if (!abort.signal.aborted) mutationObserver.observe(root, { childList: true, subtree: true });
    }
  });
  mutationObserver.observe(root, { childList: true, subtree: true });
  let resizeTimer = 0;
  window.addEventListener('resize', () => { window.clearTimeout(resizeTimer); resizeTimer = window.setTimeout(() => { bridge.setDevice(sourceDevice()); syncChrome(); }, 80); }, { signal: abort.signal });

  root.addEventListener('click', event => {
    const target = event.target as HTMLElement;
    if (target.closest<HTMLElement>('[data-sd-native-push]')) {
      event.preventDefault(); event.stopImmediatePropagation();
      void (async () => {
        const button = root.querySelector<HTMLButtonElement>('[data-sd-native-push]');
        if (!button || !nativePushStatus?.supported || !nativePushStatus.configured) return;
        button.disabled = true;
        try {
          const { data: { user } } = await getSupabase().auth.getUser();
          if (!user) throw new Error('Sign in before enabling notifications.');
          if (nativePushStatus.subscribed) await unsubscribeNativePush(user.id);
          else await subscribeToNativePush(user.id, `${navigator.platform || 'Device'} · ${new Date().toLocaleDateString()}`);
          showSharedToast(root, nativePushStatus.subscribed ? 'Native notifications disabled' : 'Native notifications enabled');
          await syncNativePushCard(true);
        } catch (error) {
          showSharedToast(root, error instanceof Error ? error.message : 'Unable to update notifications');
        } finally { button.disabled = false; }
      })();
      return;
    }
    if (options.persistentShell && target.closest('[data-a="signout"]')) {
      event.preventDefault(); event.stopImmediatePropagation();
      openSharedSignOutConfirmation(root, navigateToAuthentication); return;
    }
    if (target.closest<HTMLElement>('[data-sd-clear-data]')) {
      event.preventDefault(); event.stopImmediatePropagation(); openClearDataDialog(); return;
    }
    if (target.closest<HTMLElement>('[data-sd-settings-clear]')) {
      event.preventDefault(); event.stopImmediatePropagation(); openClearDataDialog(); return;
    }
    if (target.closest<HTMLElement>('[data-a="go:integrations"]')) {
      event.preventDefault(); event.stopImmediatePropagation(); navigateCompletedPreview('integrations'); return;
    }
    const calendar = target.closest<HTMLElement>('[data-pop="calendar"]');
    if (calendar) {
      event.preventDefault(); event.stopImmediatePropagation();
      openRecordsCalendar(root, { onApply: () => showSharedToast(root, 'Date selected for this local view') });
      return;
    }
    const sync = target.closest<HTMLElement>('[data-pop="sync"]');
    if (sync) { event.preventDefault(); event.stopImmediatePropagation(); showSharedToast(root, 'Local data is up to date'); return; }
    const account = target.closest<HTMLElement>('[data-pop="account"]');
    if (account) {
      event.preventDefault(); event.stopImmediatePropagation();
      openSharedAccountMenu(root, action => {
        if (action === 'settings') return;
        if (action === 'sheets') showSharedToast(root, 'Google Sheets is not connected', false);
        if (action === 'theme') { const next: ThemePreference = resolveTheme(readThemePreference()) === 'dark' ? 'light' : 'dark'; applyThemePreference(next); engine.settings.setAppearance(next); project(); }
        if (action === 'signout') openSharedSignOutConfirmation(root, navigateToAuthentication);
      });
      return;
    }
    const page = completedPageFor(target);
    if (page) { event.preventDefault(); event.stopImmediatePropagation(); navigateCompletedPreview(page); return; }
    window.setTimeout(persistSourceSettings, 0);
  }, { capture: true, signal: abort.signal });
  root.addEventListener('change', () => window.setTimeout(persistSourceSettings, 0), { signal: abort.signal });
  document.addEventListener('click', event => { if (!root.contains(event.target as Node) && !(event.target as Element).closest('#native-shell')) closeSharedHeaderPopovers(root); }, { capture: true, signal: abort.signal });

  installContextualAddMenu({ root, trigger: () => root.querySelector<HTMLElement>('[data-pop="add"],[data-sd-settings-add]'), items: transactionAddItems, onAction: action => { const next = action as 'cash-in' | 'expense' | 'bank-sms'; if (options.onContextualAdd) options.onContextualAdd(next); else openContextualTransactionAdd(next); } });
  const dispose = () => { abort.abort(); mutationObserver.disconnect(); if (ownsEngine) void engine.dispose(); };
  if (!options.persistentShell) window.addEventListener('pagehide', dispose, { once: true });
  root.dataset.runtimeReady = 'true'; root.dataset.runtimeRenderer = 'native-html';
  return { dispose, update: () => { if (!writing) project(); syncChrome(); } };
}

if (!document.documentElement.dataset.nativeShellPreview) void mountSettingsRuntime();
