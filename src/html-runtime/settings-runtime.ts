import { clearSignatureToast } from './signature-toast';
import { finishModalExit } from './interaction-motion';
import './settings-refinements.css';
import { SpendDeskApplicationEngine } from './application-engine';
import { completedPageFor, decorateCompletedNavigation, navigateCompletedPreview, navigateToAuthentication, openContextualTransactionAdd } from './cumulative-preview';
import { applyThemePreference, readThemePreference, resolveTheme } from '../design-system/theme';
import type { ThemePreference } from '../design-system/tokens';
import { renderDashboardHeader, renderDashboardSidebar } from './shared-dashboard-header';
import { installContextualAddMenu, transactionAddItems } from './shared-contextual-add';
import { closeSharedHeaderPopovers, installSharedNativePrecision, openRecordsCalendar, openSharedAccountMenu, openSharedConfirmation, openSharedSignOutConfirmation, showSharedToast } from './shared-native-ui';
import { formatRecordDate, validDateFormat, type VerifiedSignInMethod, type DateFormat } from './stage-settings-access';
import type { CategoryDef } from '../lib/storage';
import { smartWalletOverview, type SmartWallet } from '../lib/smartWallets';
import { getSupabase } from '../lib/supabase';
import { listNotificationLogs, markNotificationsRead, clearNotifications, deviceInfo, getNativePushStatus, subscribeToNativePush, unsubscribeNativePush, type NativePushStatus } from '../lib/webPush';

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
  familyNotifications?: {
    pending: () => Promise<string[]>;
    accept: (request: string) => Promise<boolean>;
    decline: (request: string) => Promise<void>;
  };
  engine?: SpendDeskApplicationEngine;
  persistentShell?: boolean;
  stageMode?: boolean;
  clearDevice?:()=>Promise<void>;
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

  const choices=[true,true,false];
  const fields=['transactions_on','reminders_on','hide_amounts'];
  let deviceId='';
  const setText=(node:Element|null,value:string)=>{if(node&&node.textContent!==value)node.textContent=value};
  const syncNativePushCard=async(refresh=false)=>{
    const state=root.querySelector<HTMLElement>('[data-sr-push]');
    if(!state||(!refresh&&state.dataset.checked))return;
    const info=root.querySelector('[data-push-info]');
    if(!info)return;
    state.dataset.checked='yes';
    const id=engine.store.getState().identity.userId;
    const devices=root.querySelector('[data-devices] .note');
    const master=state.closest('button')!;
    const test=root.querySelector<HTMLButtonElement>('[data-a="pushtest"]')!;
    test.disabled=master.disabled=true;
    try{
      const status=await getNativePushStatus();
      if(!status.supported){setText(info,'Push unavailable. On iPhone, add SpendReserve to the Home Screen and open it there.');setText(devices,'Unavailable');return}
      if(!id||!options.stageMode)throw Error();
      const {here,devices:list}=await deviceInfo(id);
      if(!state.isConnected||abort.signal.aborted)return;
      deviceId=here?.id||'';
      nativePushStatus={...status,configured:true,subscribed:!!here};
      master.setAttribute('aria-checked',String(!!here));
      master.disabled=!here&&status.permission==='denied';
      test.disabled=!here;
      setText(info,status.permission==='denied'?'Allow notifications in your browser settings.':here?'':'Enable push for this browser to receive alerts.');
      if(devices){
        devices.replaceChildren();
        if(!list.length)setText(devices,'No registered devices');
        for(const d of list.slice().sort((a,b)=>Number(b.id===deviceId)-Number(a.id===deviceId))){
          const item=document.createElement('div'),title=document.createElement('strong'),badge=document.createElement('span');
          item.className='sr-device';
          title.textContent=[d.browser,({MacIntel:'Mac',Win32:'Windows'} as Record<string,string>)[d.platform]||d.platform].filter(Boolean).join(' · ')||'Browser';
          badge.textContent=d.id===deviceId?'This device':'Registered';
          item.append(title,badge);devices.append(item);
        }
      }
      fields.forEach((key,i)=>{
        const el=root.querySelector('[data-choice="'+i+'"]')!.closest('button')!;
        choices[i]=here?!!here[key]:i!==2;
        el.setAttribute('aria-checked',String(choices[i]));el.disabled=!here;
      });
    }catch{setText(info,'Could not verify push setup. Reopen Notifications to retry.');setText(devices,'Device list unavailable')}
  };
  const openClearDataDialog = () => {
    const app = root.querySelector<HTMLElement>('.app');
    if (!app || app.querySelector('.sd-clear-data-overlay')) return;
    const trigger = root.querySelector<HTMLElement>('[data-a="localclear"]');
    const layer = document.createElement('div');
    layer.className = 'overlay sd-clear-data-overlay';
    layer.setAttribute('role', 'presentation');
    layer.innerHTML = `<div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="sd-clear-title">
      <h3 id="sd-clear-title">Clear all local data?</h3>
      <ul class="sd-clear-points">
        <li>${options.stageMode?'Clears local workspace preferences and records for this account and signs out here. Unsynced drafts must be saved first.':'Removes local transactions, lending records, budget, and custom categories'}</li>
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
        if(options.stageMode){
          try{
            if(!options.clearDevice)throw Error();
            await options.clearDevice();
          }catch{
            confirmBtn.disabled=false;
            const hint=layer.querySelector('label');
            if(hint)hint.textContent='Could not finish. Save pending drafts in all tabs and check your connection.';
          }
          return;
        }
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
  type InboxSnapshot = { userId: string; logs: Awaited<ReturnType<typeof listNotificationLogs>>; pending: string[] };
  let inboxSnapshot: InboxSnapshot | undefined;
  let inboxRefresh: Promise<void> | undefined;
  const resolvedRequests = new Set<string>();
  const refreshInbox = () => {
    const userId = engine.store.getState().identity.userId;
    if (!userId || abort.signal.aborted || inboxRefresh) return;
    inboxRefresh = Promise.all([listNotificationLogs(userId), options.familyNotifications?.pending().catch(() => undefined) ?? []])
      .then(([logs, pending]) => {
        if (abort.signal.aborted || engine.store.getState().identity.userId !== userId) return;
        inboxSnapshot = { userId, logs, pending: pending ?? (inboxSnapshot?.userId === userId ? inboxSnapshot.pending : []) };
        syncChrome();
      })
      .catch(() => { /* Keep the last inbox snapshot and retry in the background. */ })
      .finally(() => { inboxRefresh = undefined; });
  };

  const syncChrome = () => {
    const app = root.querySelector<HTMLElement>('.app');
    if (!app) return;
    const header = app.querySelector<HTMLElement>(':scope > .main > header');
    const restore = app.querySelector('button[data-a="pick"]');
    if (import.meta.env.MODE === 'production-rollout' && options.persistentShell &&
        bridge.snapshot().page === 'data' && restore && !app.querySelector('[data-a="backup-transfer"]')) {
      const transfer = restore.cloneNode(true) as HTMLButtonElement;
      transfer.dataset.a = 'backup-transfer';
      transfer.querySelector('.grow')!.textContent = 'Transfer backup to another Gmail';
      restore.after(transfer);
    }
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
          <button type="button" class="entry" data-a="go:integrations"><span><strong>Integrations</strong><small>Google Sheets and Drive</small></span><span aria-hidden="true">›</span></button>
        </div>
        <div class="label">Legal</div>
        <div class="group" data-sd-legal>
          <a class="entry" href="/terms.html${suffix}"${external}>Terms of Service</a>
          <a class="entry" href="/privacy.html${suffix}"${external}>Privacy Policy</a>
        </div>
        <p class="privacy sd-privacy-note"><span aria-hidden="true">✓</span><span>Your data stays in your personal workspace. Clearing data requires confirmation.</span></p>`;
    }
    const period=root.querySelector<HTMLSelectElement>('#sr-month');
    if(period&&!period.dataset.ready){
      const today=new Date();
      const months=new Set((engine.store.getState().workspace?.transactions||[]).map(t=>t.date.slice(0,7)));
      for(let i=0;i<12;i++){
        const dt=new Date(today.getFullYear(),today.getMonth()-i,1);
        months.add(dt.getFullYear()+'-'+String(dt.getMonth()+1).padStart(2,'0'));
      }
      for(const key of Array.from(months).sort().reverse()){
        const date=new Date(key+'-01T12:00:00');
        if(Number.isFinite(date.getTime()))period.add(new Option(date.toLocaleDateString('en-GB',{month:'long',year:'numeric'}),key));
      }
      period.value=today.getFullYear()+'-'+String(today.getMonth()+1).padStart(2,'0');
      period.dataset.ready='yes';period.dispatchEvent(new Event('change',{bubbles:true}));
    }
    const formats=root.querySelector<HTMLElement>('#sr-formats');
    if(formats&&!formats.dataset.ready){
      formats.dataset.ready='yes';
      const preview=()=>{
        const currency=formats.querySelector<HTMLSelectElement>('#sccurrency')!.value;
        const date=formats.querySelector<HTMLSelectElement>('#sr-date')!.value;
        const now=new Date();
        const iso=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
        if(validDateFormat(date))setText(formats.querySelector('#sr-example'),formatRecordDate(iso,date));
        if(/^[A-Z]{3}$/.test(currency))setText(formats.querySelector('#sr-amount'),new Intl.NumberFormat('en-GB',{style:'currency',currency}).format(12500));
      };
      formats.addEventListener('sr-preview',preview);preview();
    }
    const plan=root.querySelector<HTMLElement>('#sr-plan');
    if(plan&&!plan.dataset.ready){plan.dataset.ready='yes';plan.dispatchEvent(new Event('sr-plan-ready',{bubbles:true}));}
    const inbox=root.querySelector<HTMLElement>('#sr-inbox');
    const userId=engine.store.getState().identity.userId;
    if (inbox && userId && inboxSnapshot?.userId === userId) {
      const { logs: result, pending } = inboxSnapshot;
      const pendingFamily = pending.filter(id => !resolvedRequests.has(id));
      const signature = JSON.stringify([result, pendingFamily]);
      if (inbox.dataset.inboxSignature !== signature) {
        inbox.dataset.inboxSignature = signature;
        const pendingRequests = new Set(pendingFamily);
        const linkedRequest = new URL(location.href).searchParams.get('request');
        let focusedRequest = Boolean(linkedRequest && inbox.dataset.focusedRequest === linkedRequest);
        const rows = result.rows;
        if(!inbox.isConnected||abort.signal.aborted||userId!==engine.store.getState().identity.userId)return;
        const key = 'sr-notifications:' + userId;
        let state: { read: string[]; cleared: string; filter: 'all' | 'unread' } = {read: [], cleared: result.clearedAt || '', filter: 'all'};
        try {
          const saved = JSON.parse(localStorage.getItem(key) || '{}');
          if (Array.isArray(saved.read) && typeof saved.cleared === 'string' && !state.cleared) state = { ...state, ...saved, filter: saved.filter === 'unread' ? 'unread' : 'all' };
        } catch { /* Storage may be unavailable in private browsing. */ }
        const persist = () => { try { localStorage.setItem(key, JSON.stringify(state)); } catch {} };
        const button = (label: string, act: () => void) => {
          const el = document.createElement('button'); el.type = 'button'; el.textContent = label;
          el.addEventListener('click', act); return el;
        };
        function statement(raw: string, kind: string): string[] {
  const pieces = raw.split(' · ').map(part => part.trim()).filter(Boolean);
  const amount = pieces[1] || '';
  if (kind === 'backup_failure' || /backup failed|backup needs attention/i.test(raw)) return ['Backup failed', 'Google Drive · Review backup settings'];
  if (kind === 'backup_success' || /backup completed|backup saved/i.test(raw)) return ['Backup saved', 'Google Drive'];
  if (kind === 'expense' || pieces[0] === 'Expense recorded') return [amount ? amount + ' spent' : 'Expense recorded', pieces.slice(2).join(' · ') || 'Transactions'];
  if (kind === 'income' || pieces[0] === 'Income received') return [amount ? amount + ' received' : 'Income received', pieces.slice(2).join(' · ') || 'Transactions'];
  return [pieces[0] || 'SpendReserve', pieces.slice(1).join(' · ') || ''];
        }
        const formatDetail = (raw: string) => {
          const clean = raw.trim();
          if (!clean) return '';
          if (/^spendreserve$/i.test(clean)) return 'Transactions';
          if (/^transactions?$/i.test(clean)) return 'Transactions';
          return clean.split(' · ').map(part => part.trim()).filter(Boolean).join(' · ');
        };
        const render = () => {
          inbox.replaceChildren();
          const visible = rows.filter(r => !state.cleared || r.created_at > state.cleared);
          // The server read_at value is the canonical state. Local storage is
          // only a filter preference and must never make the bell disagree
          // with another signed-in device.
          const unread = (r: typeof rows[number]) => !r.read_at;
          const controls = document.createElement('div'); controls.className = 'sr-history-actions';
          const unreadRows = visible.filter(unread);
          const segments = document.createElement('div'); segments.className = 'sr-history-segments';
          const allButton = button(`All ${visible.length}`, () => { state.filter = 'all'; persist(); render(); });
          const unreadButton = button(`Unread ${unreadRows.length}`, () => { state.filter = 'unread'; persist(); render(); });
          allButton.className = `sr-history-segment${state.filter !== 'unread' ? ' is-selected' : ''}`;
          unreadButton.className = `sr-history-segment${state.filter === 'unread' ? ' is-selected' : ''}`;
          allButton.setAttribute('aria-pressed', String(state.filter !== 'unread'));
          unreadButton.setAttribute('aria-pressed', String(state.filter === 'unread'));
          segments.append(allButton, unreadButton);
          controls.append(segments);
          const actions = document.createElement('div'); actions.className = 'sr-history-action-group';
          const markAll = button('', () => {
            void markNotificationsRead(userId, visible.map(r => String(r.id))).then(() => { visible.forEach(r => { r.read_at = new Date().toISOString(); }); state.read = []; persist(); window.dispatchEvent(new CustomEvent("spendreserve:notifications-changed")); render(); }).catch(() => {});
          });
          markAll.className = 'sr-history-mark-read'; markAll.disabled = unreadRows.length === 0;
          markAll.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 12.5 3 3 5-6"/><path d="m10.5 12.5 3 3 6-7"/></svg><span>Mark all read</span>';
          markAll.setAttribute('aria-label', 'Mark all notifications as read');
          actions.append(markAll);
          const settingsButton = button('', () => bridge.restorePage('notifications'));
          settingsButton.className = 'sr-history-settings';
          settingsButton.setAttribute('aria-label', 'Notification settings');
          settingsButton.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.75a2 2 0 0 1 2 2v.18a6.75 6.75 0 0 1 1.7.98l.16-.09a2 2 0 1 1 2 3.46l-.16.09a6.75 6.75 0 0 1 0 1.96l.16.09a2 2 0 1 1-2 3.46l-.16-.09a6.75 6.75 0 0 1-1.7.98v.18a2 2 0 1 1-4 0v-.18a6.75 6.75 0 0 1-1.7-.98l-.16.09a2 2 0 1 1-2-3.46l.16-.09a6.75 6.75 0 0 1 0-1.96l-.16-.09a2 2 0 1 1 2-3.46l.16.09a6.75 6.75 0 0 1 1.7-.98v-.18a2 2 0 0 1 2-2Z"/><circle cx="12" cy="12" r="2.35"/></svg>';
          actions.append(settingsButton);
          controls.append(actions);
          inbox.append(controls);
          const filtered = state.filter === 'unread' ? visible.filter(unread) : visible;
          if (!filtered.length) {
            const empty = document.createElement('div');
            empty.className = 'sr-empty-state';
            empty.innerHTML = `<span class="sr-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M18 9a6 6 0 0 0-12 0c0 5-2 6-2 8h16c0-2-2-3-2-8"/><path d="M10 20q2 2 4 0"/></svg></span><strong>${state.filter === 'unread' ? 'All caught up' : 'No notifications yet'}</strong><p>${state.filter === 'unread' ? 'You have read all notifications.' : 'When you receive alerts, they will appear here.'}</p>`;
            inbox.append(empty);
          }
          const today = new Date(), yesterday = new Date(); yesterday.setDate(today.getDate()-1);
          let previous = '';
          let groupContainer: HTMLElement | null = null;
          for (const row of filtered) {
            const date = new Date(row.created_at), day = date.toDateString();
            const group = day === today.toDateString() ? 'Today' : day === yesterday.toDateString() ? 'Yesterday' : date.toLocaleDateString([], { year: 'numeric', month: 'long', day: 'numeric' });
            if (group !== previous) { const heading = document.createElement('h3'); heading.textContent = group; inbox.append(heading); groupContainer = document.createElement('div'); groupContainer.className = 'sr-history-group'; inbox.append(groupContainer); previous = group; }
            const rawBody = (row.body || '').trim();
            const parsed = statement(rawBody || row.title || '', '');
            const title = row.title && row.title !== 'SpendReserve' ? row.title : parsed[0];
            const detail = formatDetail(rawBody) || (rawBody ? parsed[1] : '');
            const mark = () => { if(unread(row)){ void markNotificationsRead(userId, [String(row.id)]).then(() => { row.read_at = new Date().toISOString(); state.read = state.read.filter(id => id !== String(row.id)); persist(); window.dispatchEvent(new CustomEvent("spendreserve:notifications-changed")); render(); }).catch(() => {}); } };
            const item = document.createElement('article');
            const entry = button(title, () => { mark(); render(); });
            entry.className = 'sr-history-entry'; entry.dataset.unread = String(unread(row));
            entry.setAttribute('aria-label', (unread(row) ? 'Unread. ' : 'Read. ') + title);
            const caption = document.createElement('small');
            caption.textContent = detail;
            const time=document.createElement('time'); time.dateTime=date.toISOString(); time.textContent=date.toLocaleString([], {hour:'numeric',minute:'2-digit'});
            item.append(entry,caption,time);
            if (row.url?.startsWith('?route=family-connect') || row.url?.startsWith('?route=settings&sub=inbox')) {
              const id = new URLSearchParams(row.url).get('request');
              if (id && id === linkedRequest && !focusedRequest) {
                focusedRequest = true; inbox.dataset.focusedRequest = id;
                requestAnimationFrame(() => { if (item.isConnected) item.scrollIntoView({ block: 'nearest' }); });
              }
              if (id && pendingRequests.has(id) && options.familyNotifications) {
                const actions = document.createElement('div');
                actions.className = 'fc-history-actions fc-theme';
                const accept = button('Accept', () => {
                  accept.disabled = true;
                  decline.disabled = true;
                  void options.familyNotifications?.accept(id).then(accepted => {
                    if (accepted) {
                      resolvedRequests.add(id);
                      pendingRequests.delete(id);
                      mark();
                      render();
                      clearSignatureToast();
                      showSharedToast(root, 'Connection accepted.');
                    }
                  }).catch(() => showSharedToast(root, 'Could not accept. Try again.', false)).finally(() => {
                    accept.disabled = false;
                    decline.disabled = false;
                  });
                });
                const decline = button('Decline', () => {
                  decline.disabled = true;
                  accept.disabled = true;
                  void options.familyNotifications?.decline(id).then(() => {
                    resolvedRequests.add(id); pendingRequests.delete(id); mark(); render();
                    clearSignatureToast();
                    showSharedToast(root, 'Request declined.');
                  }).catch(() => showSharedToast(root, 'Could not decline. Try again.', false)).finally(() => {
                    decline.disabled = false;
                    accept.disabled = false;
                  });
                });
                actions.append(accept, decline);
                item.append(actions);
              }
            }
            if (title === 'Backup failed') item.append(button('Review backup', () => {
              mark(); bridge.restorePage('data');
            }));
            groupContainer?.append(item);
          }
          if (visible.length) {
            const clear = button('', () => {
              openSharedConfirmation(root, { title: 'Clear notification history?', message: 'This will remove all notifications from your history. Your financial records will not be affected.', confirmLabel: 'Clear all', destructive: true, onConfirm: () => { void clearNotifications(userId).then(now => { state.cleared = now; visible.forEach(r => { r.read_at = now; }); persist(); window.dispatchEvent(new CustomEvent("spendreserve:notifications-changed")); render(); }).catch(() => {}); } });
            });
            clear.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="m7 7 .8 13h8.4L17 7"/><path d="M10 11v5M14 11v5"/></svg><span>Clear notification history</span>';
            clear.setAttribute('aria-label', 'Clear notification history');
            clear.className = 'sr-history-clear'; inbox.append(clear);
          }
        };
        render();
      }
    }
    if (inbox && !inbox.dataset.inboxOpen) {
      inbox.dataset.inboxOpen = 'true';
      refreshInbox();
    }
    void syncNativePushCard();
    root.querySelectorAll<HTMLElement>('[data-service]').forEach(node=>{
      const value=root.dataset[node.dataset.service!];
      if(value)setText(node,value);
    });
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
      wallets: smartWalletOverview(state.workspace?.transactions || []).filter(w=>w.metric==='balance'),
      categories: toSourceCategories(state.workspace?.categories || []).map(category=>({...category,used:state.workspace?.transactions.filter(tx=>tx.category.trim().toLowerCase()===category.name.trim().toLowerCase()).length||0})),
    });
    bridge.setTheme(resolveTheme(preference) === 'dark' ? 'Dark' : 'Light');
    bridge.setDevice(sourceDevice());
  };
  project(); syncChrome(); installSharedNativePrecision(root);
  refreshInbox();
  const inboxTimer = window.setInterval(() => {
    if (!document.hidden && root.querySelector('#sr-inbox') && (!options.persistentShell || root.closest('.ns-route.is-active'))) refreshInbox();
  }, 8000);
  window.addEventListener('spendreserve:notifications-changed', refreshInbox, { signal: abort.signal });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshInbox(); }, { signal: abort.signal });

  const persistSourceSettings = (appearanceChanged=false) => {
    if (writing) return;
    const source = bridge.snapshot();
    const preference = preferenceFor(source.appearance);
    const state = engine.store.getState();
    if (appearanceChanged && readThemePreference() !== preference) {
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
    const button=target.closest<HTMLButtonElement>('button[data-a]');
    const action=button?.dataset.a||'';
    if(button&&/^(pushdevice|pushtest|pushpref:[012])$/.test(action)){
      event.preventDefault();event.stopImmediatePropagation();
      if(button.disabled)return;
      button.disabled=true;
      void (async()=>{
        try{
          if(action.startsWith('pushpref:')){
            const index=Number(action.slice(-1));
            if(!deviceId)throw Error();
            const next=!choices[index];
            const {error}=await getSupabase().from('web_push_subscriptions').update({[fields[index]]:next}).eq('id',deviceId).select('id').single();
            if(error)throw error;
            choices[index]=next;
            button.setAttribute('aria-checked',String(next));
            return;
          }
          const id=engine.store.getState().identity.userId;
          if(!id||!options.stageMode||!nativePushStatus?.configured||!nativePushStatus.supported)throw Error();
          if(action==='pushtest'){
            const {data,error}=await getSupabase().functions.invoke('send-web-push',{body:{title:'SpendReserve',body:'Test notification from SpendReserve',type:'test'}});
            if(error||!data)throw Error();
            if(!data.delivered){
              showSharedToast(root,data.total ? 'Push service did not accept the test.' : 'Enable push on this device first.',false);
              return;
            }
            showSharedToast(root,'Test accepted for '+data.delivered+' device(s). Check Notification Center.');
          }else{
            if(nativePushStatus.subscribed)await unsubscribeNativePush(id);
            else await subscribeToNativePush(id);
            await syncNativePushCard(true);
          }
        }catch{showSharedToast(root,'Could not update alerts. Check notification permissions and connection.',false)}
        finally{if(action!=='pushdevice')button.disabled=false;else if(button.disabled)void syncNativePushCard(true)}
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
    if (target.closest<HTMLElement>('[data-a="localclear"]')) {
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
    const appearanceChanged=!!target.closest('[data-a^="appearance:"]');
    if(appearanceChanged||!options.stageMode)window.setTimeout(()=>persistSourceSettings(appearanceChanged),0);
  }, { capture: true, signal: abort.signal });
  root.addEventListener('change', () => !options.stageMode&&window.setTimeout(()=>persistSourceSettings(), 0), { signal: abort.signal });
  document.addEventListener('click', event => { if (!root.contains(event.target as Node) && !(event.target as Element).closest('#native-shell')) closeSharedHeaderPopovers(root); }, { capture: true, signal: abort.signal });

  installContextualAddMenu({ root, trigger: () => root.querySelector<HTMLElement>('[data-pop="add"],[data-sd-settings-add]'), items: transactionAddItems, onAction: action => { const next = action as 'cash-in' | 'expense' | 'bank-sms'; if (options.onContextualAdd) options.onContextualAdd(next); else openContextualTransactionAdd(next); } });
  const dispose = () => { window.clearInterval(inboxTimer); abort.abort(); mutationObserver.disconnect(); if (ownsEngine) void engine.dispose(); };
  if (!options.persistentShell) window.addEventListener('pagehide', dispose, { once: true });
  root.dataset.runtimeReady = 'true'; root.dataset.runtimeRenderer = 'native-html';
  return { dispose, update: () => { if (!writing) project(); syncChrome(); } };
}

if (!document.documentElement.dataset.nativeShellPreview) void mountSettingsRuntime();
