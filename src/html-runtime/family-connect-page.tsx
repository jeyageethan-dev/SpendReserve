import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowLeftRight, Check, CheckCircle2, ChevronLeft, ChevronRight, LoaderCircle, Ellipsis, Eye, Link2, Pencil, Trash2,
  History, Inbox, LockKeyhole, LogIn, Mail, Plus, Send, ShieldCheck, SlidersHorizontal, UserPlus, Users, X,
} from 'lucide-react';
import {
  FamilyAccessError, getFamilyDirectory, respondToFamilyRequest, revokeFamilyConnection, saveFamilyPermissions, sendFamilyRequest,
  type FamilyConnection, type FamilyDirection, type FamilyDirectory, type FamilyPermissions, type FamilyRequest,
} from '../lib/familyAccess';
import { permissionSummary, requestSender, viewAndManage, viewOnly } from './family-permissions';
import { clearSignatureToast, showSignatureToast } from './signature-toast';
import { confirmStageAction } from './stage-confirmation';
import './family-connect-page.css';

type Options = {
  actorId: string;
  actorName: () => string;
  openHistory: () => void;
  actorEmail?: string;
  back: () => void;
  switchAccount: (owner: FamilyMember) => Promise<void>;
  selected: () => string | undefined;
  visited: () => void;
};
export type FamilyMember = { id: string; name: string; mine?: FamilyConnection; theirs?: FamilyConnection };

export function familyMembers(directory: FamilyDirectory, actorId: string): FamilyMember[] {
  const members = new Map<string, FamilyMember>();
  for (const connection of directory.connections) {
    if (connection.status !== 'active') continue;
    const personal = connection.owner_id === actorId;
    const id = personal ? connection.member_id : connection.owner_id;
    const member = members.get(id) ?? { id, name: directory.names[id] || connection.display_name || 'Family member' };
    if (personal) member.theirs = connection;
    else member.mine = connection;
    members.set(id, member);
  }
  return [...members.values()];
}

function Avatar({ name, index = 0, large }: { name: string; index?: number; large?: boolean }) {
  return <span className={`fc-avatar fc-avatar-${index % 3}${large ? ' fc-avatar-large' : ''}`} aria-hidden="true">{name.trim().slice(0, 1).toUpperCase()}</span>;
}

function Modal({ title, subtitle, children, close }: { title: string; subtitle?: string; children: ReactNode; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { if (element?.open) element.close(); };
  }, []);
  return (
    <dialog className={`fc-dialog fc-theme${subtitle ? ' fc-v6-dialog' : ''}`} ref={dialog} aria-label={title} onCancel={event => { event.preventDefault(); close(); }}>
      <header className="fc-header"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><button className="fc-icon" type="button" aria-label="Close" onClick={close}><X /></button></header>
      {children}
    </dialog>
  );
}

const toggles = [
  ['read', 'View financial records', Eye], ['create', 'Add transactions', Plus],
  ['edit', 'Edit transactions', Pencil], ['delete', 'Delete transactions', Trash2],
  ['lending', 'View lending and borrowing', ArrowLeftRight],
] as const;

function PermissionToggles({ value, change }: { value: FamilyPermissions; change: (next: FamilyPermissions) => void }) {
  return <div className="fc-toggles">{toggles.map(([key, label]) => (
    <label key={key}>{label}<span className="fc-toggle-control"><input type="checkbox" role="switch" checked={Boolean(value[key])} disabled={key !== 'read' && !value.read}
      onChange={event => change(key === 'read' && !event.target.checked
        ? { ...value, read: false, create: false, edit: false, delete: false, lending: false }
        : { ...value, [key]: event.target.checked })} /><span className="fc-toggle-track" aria-hidden="true" /></span></label>
  ))}</div>;
}

const noAccess: FamilyPermissions = { ...viewOnly, read: false };
const accessLevels = [
  { key: 'none', label: 'No access', permissions: noAccess },
  { key: 'viewer', label: 'Viewer', permissions: viewOnly },
  { key: 'contributor', label: 'Contributor', permissions: { ...viewOnly, create: true } },
] as const;

function samePermissions(left: FamilyPermissions, right: FamilyPermissions) {
  return toggles.every(([key]) => Boolean(left[key]) === Boolean(right[key]));
}

function PermissionRows({ value, change }: {
  value: FamilyPermissions; change?: (next: FamilyPermissions) => void;
}) {
  return <div className="fc-v6-permissions">{[
    { title: 'Transactions', items: toggles.slice(0, 4) },
    { title: 'Lending & borrowing', items: toggles.slice(4) },
  ].map(({ title, items }) => <section key={title}>
    <h3>{title}</h3>
    {items.map(([key, label, Icon]) => {
      const allowed = Boolean(value[key]);
      const content = <><Icon aria-hidden="true" /><span>{label}</span></>;
      return change ? <label className="fc-v6-permission" key={key}>
        {content}
        <span className="fc-toggle-control"><input type="checkbox" role="switch" checked={allowed}
          disabled={key !== 'read' && !value.read}
          onChange={event => change(key === 'read' && !event.target.checked
            ? { ...value, ...noAccess, lending: false, manage_connections: value.manage_connections }
            : { ...value, [key]: event.target.checked })} /><span className="fc-toggle-track" aria-hidden="true" /></span>
      </label> : <div className="fc-v6-permission" key={key}>{content}
        <span className={`fc-permission-mark${allowed ? ' is-allowed' : ''}`} role="img" aria-label={allowed ? 'Granted' : 'Not granted'}>
          {allowed ? <Check /> : <span aria-hidden="true">—</span>}
        </span>
      </div>;
    })}
  </section>)}</div>;
}

function PermissionPresets({ value, change, preset, onPreset }: {
  value: FamilyPermissions; change: (next: FamilyPermissions) => void;
  preset: string; onPreset: (next: string) => void;
}) {
  return <fieldset className="fc-presets">
    <legend>Access permissions</legend>
    <div className="fc-card fc-choices">
      {[
        { key: 'view', label: 'View only', detail: 'View financial information without modifying records.', icon: Eye },
        { key: 'manage', label: 'View & manage', detail: 'View, add and edit transactions.', icon: ShieldCheck },
        { key: 'custom', label: 'Custom access', detail: 'Choose individual permissions.', icon: SlidersHorizontal },
      ].map(({ key, label, detail, icon: Icon }) => (
        <label key={key} className="fc-choice">
          <Icon /><span><strong>{label}</strong><small>{detail}</small></span>
          <input type="radio" name="preset" checked={preset === key} onChange={() => {
            onPreset(key);
            change({ ...(key === 'view' ? viewOnly : key === 'manage' ? viewAndManage : value), delete: false });
          }} /><span className="fc-choice-mark">{preset === key && <CheckCircle2 />}</span>
        </label>
      ))}
    </div>
    {preset === 'custom' && <PermissionToggles value={value} change={change} />}
  </fieldset>;
}

function FirstVisit({ connect, back }: { connect: () => void; back: () => void }) {
  return <>
    <header className="fc-header"><div className="fc-title"><button className="ns-subpage-back" type="button" aria-label="Back" onClick={back}><ChevronLeft /></button><h1>Family Connect</h1></div></header>
    <section className="fc-card fc-welcome">
      <span className="fc-welcome-icon"><Users /></span>
      <h2>Manage together, stay separate.</h2>
      <p>Connect with family members and manage their accounts with permission, without mixing your personal finances.</p>
      <button className="fc-button fc-solid" type="button" onClick={connect}><UserPlus />Connect an account</button>
    </section>
    <section className="fc-card fc-how">
      <h2>How it works</h2>
      {[
        { title: 'Send a request', description: "Enter a family member's registered email address.", icon: Mail },
        { title: 'Get approval', description: 'They approve your request and choose your permissions.', icon: ShieldCheck },
        { title: 'Switch accounts', description: 'Manage approved accounts within your existing workspace.', icon: ArrowLeftRight },
      ].map(({ title, description, icon: Icon }) => <div className="fc-how-row" key={title}><Icon /><div><strong>{title}</strong><p>{description}</p></div></div>)}
    </section>
    <p className="fc-privacy"><LockKeyhole />Your personal financial records stay separate.</p>
  </>;
}

function FamilyPage({ options, entry, loadDirectory }: {
  options: Options;
  entry: { visible: boolean };
  loadDirectory: () => Promise<FamilyDirectory>;
}) {
  const [directory, setDirectory] = useState<FamilyDirectory>();
  const [memberId, setMemberId] = useState('');
  const [editing, setEditing] = useState<FamilyPermissions>(noAccess);
  const [accessLevel, setAccessLevel] = useState('none');
  const [permissionTab, setPermissionTab] = useState<'received' | 'shared'>('received');
  const [dialog, setDialog] = useState<'connect' | 'permissions' | 'manage' | 'disconnect' | 'sent' | 'activity' | null>(null);
  const [direction, setDirection] = useState<FamilyDirection>('access');
  const [email, setEmail] = useState('');
  const [permissions, setPermissions] = useState<FamilyPermissions>(viewOnly);
  const [preset, setPreset] = useState('view');
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [switchingId, setSwitchingId] = useState<string>();
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const inFlight = useRef(false);
  const main = useRef<HTMLElement>(null);
  const loaded = useRef(false);
  const refresh = async () => {
    const request = ++sequence.current;
    const result = await loadDirectory();
    if (request !== sequence.current) return;
    loaded.current = true;
    setDirectory(result);
    setError(current => current === 'Could not load Family Connect. Try again.' ? '' : current);
  };

  useEffect(() => {
    if (!entry.visible) setDialog(null);
    const refreshVisible = () => {
      if (!document.hidden) void refresh().catch(() => {
        if (entry.visible && !loaded.current) setError(current => current || 'Could not load Family Connect. Try again.');
      });
    };
    refreshVisible();
    const timer = entry.visible ? window.setInterval(refreshVisible, 8000) : undefined;
    window.addEventListener('spendreserve:notifications-changed', refreshVisible);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      sequence.current++;
      window.clearInterval(timer);
      window.removeEventListener('spendreserve:notifications-changed', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [entry.visible]);
  useEffect(() => {
    if (entry.visible && directory) options.visited();
  }, [entry.visible, directory, options]);
  useEffect(() => {
    if (!entry.visible) return;
    const dismiss = (event: PointerEvent) => {
      for (const menu of main.current?.querySelectorAll<HTMLDetailsElement>('.fc-connection-more[open]') ?? []) {
        if (event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
      }
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [entry.visible]);

  const act = async (operation: () => Promise<unknown>, success = '', close = false) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      await operation();
      if (close) setDialog(null);
      if (success) {
        if (main.current && entry.visible) {
          clearSignatureToast();
          showSignatureToast(main.current, success, true, 'success');
        }
        window.dispatchEvent(new Event('spendreserve:notifications-changed'));
        await refresh().catch(() => setError('Change saved. Refresh to update this view.'));
      }
    } catch (problem) {
      const denied = problem instanceof FamilyAccessError && problem.status === 403;
      const message = denied ? 'Access denied' : problem instanceof Error ? problem.message : 'Something went wrong. Try again.';
      if (denied) setDialog(null);
      if (dialog && !denied) setError(message);
      if (main.current && entry.visible) showSignatureToast(main.current, message, false, denied ? 'warning' : 'error');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const run = (operation: () => Promise<unknown>, success?: string, close?: boolean) => { void act(operation, success, close); };
  const switchMember = (connected: FamilyMember, menu?: HTMLDetailsElement | null) => run(async () => {
    setSwitchingId(connected.id);
    try {
      await options.switchAccount(options.selected() === connected.id
        ? { id: options.actorId, name: options.actorName() } : connected);
      if (menu) menu.open = false;
    } finally { setSwitchingId(undefined); }
  });
  const startConnect = () => {
    setEmail(''); setDirection('access'); setPermissions(viewOnly); setPreset('view'); setReview(false); setError(''); setDialog('connect');
  };
  const close = () => { if (!busy) { setDialog(null); setError(''); } };
  const openDialog = (next: typeof dialog) => { setError(''); setDialog(next); };
  const openMember = (connected: FamilyMember, next: 'permissions' | 'manage' | 'disconnect') => {
    if (next !== 'permissions' && !connected.theirs) return;
    setMemberId(connected.id);
    setPermissionTab(next === 'permissions' && connected.mine ? 'received' : 'shared');
    if (next === 'manage' && connected.theirs) {
      const existing = connected.theirs.permissions;
      setEditing(existing);
      setAccessLevel(accessLevels.find(level => samePermissions(level.permissions, existing))?.key ?? 'custom');
    }
    openDialog(next);
  };
  const members = directory ? familyMembers(directory, options.actorId) : [];
  const pending = directory?.requests.filter(request => request.status === 'pending') ?? [];
  const incoming = pending.filter(request => requestSender(request) !== options.actorId);
  const receipts = directory?.sent ?? [];
  const sent = receipts.filter(request => request.status === 'pending');
  const legacySent = pending.filter(request => requestSender(request) === options.actorId);
  const member = members.find(candidate => candidate.id === memberId);
  const shared = member?.theirs?.permissions ?? noAccess;
  const dirty = !samePermissions(editing, shared);
  const firstVisit = directory && !directory.connections.length && !directory.requests.length && !receipts.length;
  const nameOf = (id: string) => directory?.names[id] || 'A family member';
  const selfRequest = options.actorEmail?.toLowerCase() === email.trim().toLowerCase();
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && !selfRequest;
  const onConnect = (event: FormEvent) => {
    event.preventDefault();
    if (!validEmail) return;
    if (direction === 'share' && !review) { setReview(true); return; }
    void (async () => {
      if (permissions.delete && !await confirmStageAction({ title: 'Allow transaction deletion?', message: 'The recipient will be able to delete permitted transactions in your account.', confirmLabel: 'Allow deletion', destructive: true })) return;
      run(() => sendFamilyRequest(email.trim(), direction, permissions), direction === 'share' ? 'Invitation submitted.' : 'Request submitted.', true);
    })();
  };

  const saveAccess = async (event: FormEvent) => {
    event.preventDefault();
    const connection = member?.theirs;
    if (!member || !connection || !dirty || busy) return;
    if (editing.delete && !shared.delete && !await confirmStageAction({
      title: 'Allow transaction deletion?', message: `${member.name} will be able to delete permitted transactions in your account.`,
      confirmLabel: 'Allow deletion', destructive: true,
    })) return;
    run(async () => {
      await saveFamilyPermissions(connection.id, editing);
      setDirectory(current => current && { ...current, connections: current.connections.map(item =>
        item.id === connection.id ? { ...item, permissions: editing } : item) });
      openDialog('permissions');
    }, 'Permissions saved.');
  };

  return (
    <main className="fc-page fc-theme" ref={main}>
      {firstVisit ? <FirstVisit connect={startConnect} back={options.back} /> : (
        <header className="fc-header fc-page-heading">
          <div className="fc-title"><button className="ns-subpage-back" type="button" aria-label="Back" onClick={options.back}><ChevronLeft /></button><h1>Family Connect</h1></div>
          <button className="fc-button fc-primary" type="button" onClick={startConnect}><Plus />Connect</button>
        </header>
      )}
      {!dialog && error && <div className="fc-feedback" role="alert">{error}{!directory && <button type="button" onClick={() => run(refresh)}>Retry</button>}</div>}
      {directory && !firstVisit && <>
        {incoming.length > 0 && <button className="fc-card fc-request-link" type="button" onClick={options.openHistory}>
          <span className="fc-icon-tile"><Inbox /></span><span><strong>Connection request</strong><small>Awaiting your approval</small></span>
          <span className="fc-count">{incoming.length}</span><ChevronRight />
        </button>}
        <section className="fc-connections" aria-labelledby="fc-connections-title">
          <div className="fc-heading"><h2 id="fc-connections-title">Connections</h2><span aria-label={`${members.length} connections`}>{members.length}</span></div>
          <div className="fc-card fc-connections-card">
            {members.length === 0 && <p className="fc-empty">No connected accounts yet.</p>}
            {members.map(connected => <div className="fc-connection" key={connected.id}>
              <Avatar name={connected.name} />
              <div className="fc-connection-copy"><strong>{connected.name}</strong>
                <small><Link2 />{options.selected() === connected.id ? 'Connected · Active' : 'Connected'}</small></div>
              <button type="button" className="fc-button fc-outline" onClick={() => openMember(connected, 'permissions')}
                aria-label={`Permissions for ${connected.name}`}><ShieldCheck />Permissions</button>
              {!connected.theirs && (connected.mine?.permissions.read || options.selected() === connected.id) &&
                <button type="button" className="fc-button fc-outline fc-direct-switch"
                  aria-label={options.selected() === connected.id ? 'Return to personal' : 'Switch account'}
                  title={options.selected() === connected.id ? 'Return to personal' : 'Switch account'}
                  disabled={busy} aria-busy={switchingId === connected.id} onClick={() => switchMember(connected)}>
                  {switchingId === connected.id ? <LoaderCircle className="fc-spinner" aria-hidden="true" /> : <ArrowLeftRight aria-hidden="true" />}
                </button>}
              {connected.theirs &&
                <details className="fc-connection-more" onKeyDown={event => {
                  if (event.key !== 'Escape' || !event.currentTarget.open) return;
                  event.stopPropagation();
                  event.currentTarget.open = false;
                  event.currentTarget.querySelector('summary')?.focus();
                }}>
                  <summary aria-label={`More actions for ${connected.name}`}><Ellipsis /></summary>
                  <div className="fc-connection-menu" onClick={event => { if (!(event.target as Element).closest('[data-fc-switch]')) event.currentTarget.closest('details')!.open = false; }}>
                    <button type="button" onClick={() => openMember(connected, 'manage')}>Manage access</button>
                    {connected.mine?.permissions.read && options.selected() !== connected.id &&
                      <button type="button" data-fc-switch disabled={busy} aria-busy={switchingId === connected.id}
                        onClick={event => switchMember(connected, event.currentTarget.closest('details'))}>
                        {switchingId === connected.id && <LoaderCircle className="fc-spinner" aria-hidden="true" />}Switch account
                      </button>}
                    {options.selected() === connected.id && <button type="button" data-fc-switch disabled={busy} aria-busy={switchingId === connected.id}
                      onClick={event => switchMember(connected, event.currentTarget.closest('details'))}>
                      {switchingId === connected.id && <LoaderCircle className="fc-spinner" aria-hidden="true" />}Return to personal
                    </button>}
                    <button type="button" className="fc-disconnect-action"
                      onClick={() => openMember(connected, 'disconnect')}>Disconnect account</button>
                  </div>
                </details>}
            </div>)}
          </div>
        </section>
        <section className="fc-activity" aria-labelledby="fc-activity-title">
          <div className="fc-heading"><h2 id="fc-activity-title">Activity</h2></div>
          <div className="fc-card fc-manage">
            <button type="button" onClick={() => openDialog('sent')}><Send />Sent requests<span>{sent.length + legacySent.length > 0 ? `${sent.length + legacySent.length} pending` : ''}</span><ChevronRight /></button>
            <button type="button" onClick={() => openDialog('activity')}><History />Connection activity<span /><ChevronRight /></button>
          </div>
        </section>
      </>}
      {directory && (dialog === 'sent' || dialog === 'activity') && <Modal title={dialog === 'sent' ? 'Sent requests' : 'Connection activity'}
        subtitle={dialog === 'sent' ? 'Manage your outgoing connections' : 'Review connection changes'} close={close}>
        <div className="fc-v6-body fc-history">
          {(dialog === 'sent' ? legacySent : directory.requests).map(request => {
            const other = request.owner_id === options.actorId ? request.requester_id : request.owner_id;
            return <div className="fc-history-row" key={request.id}><span><strong>{nameOf(other)}</strong><small>{request.direction === 'share' ? 'Share account' : 'Access request'} · {request.status}</small></span>
              {dialog === 'sent' && <button className="fc-button fc-outline" onClick={() => run(() => respondToFamilyRequest(request.id, 'cancel'), 'Request cancelled.')} disabled={busy}>Cancel request</button>}
            </div>;
          })}
          {dialog === 'activity' && directory.connections.filter(connection => connection.status !== 'active').map(connection =>
            <div className="fc-history-row" key={connection.id}><span><strong>{nameOf(connection.owner_id === options.actorId ? connection.member_id : connection.owner_id)}</strong><small>Disconnected</small></span></div>)}
          {(dialog === 'sent' ? sent : receipts).map(request => <div className="fc-history-row" key={request.id}>
            <span><strong>{request.target_email}</strong><small>{request.direction === 'share' ? 'Share account' : 'Access request'} · {request.status}</small></span>
            {dialog === 'sent' && <button className="fc-button fc-outline" onClick={() => run(() => respondToFamilyRequest(request.id, 'cancel'), 'Request cancelled.')} disabled={busy}>Cancel request</button>}
          </div>)}
          {dialog === 'sent' && sent.length + legacySent.length === 0 && <p className="fc-empty">No pending sent requests.</p>}
          {dialog === 'activity' && !directory.requests.length && !receipts.length && directory.connections.every(connection => connection.status === 'active') && <p className="fc-empty">No recent connection activity.</p>}
        </div>
      </Modal>}
      {member && dialog === 'permissions' && <Modal key="permissions" title="Permissions" subtitle={member.name} close={close}>
        <div className="fc-v6-body">
          <div className="fc-segments" role="group" aria-label="Sharing direction">
            <button type="button" aria-pressed={permissionTab === 'received'} onClick={() => setPermissionTab('received')}>Shared with me</button>
            <button type="button" aria-pressed={permissionTab === 'shared'} onClick={() => setPermissionTab('shared')}>Shared by me</button>
          </div>
          <p className="fc-access-context">{permissionTab === 'received' ? 'Access to the connected account' : 'Access to my personal account'}</p>
          {permissionTab === 'shared' && !shared.read ? <div className="fc-access-empty">
            <span className="fc-icon-tile"><LockKeyhole /></span><h3>No access shared</h3>
            <p>You’re currently sharing no access to your personal account with {member.name}.</p>
            {member.theirs && <button type="button" className="fc-access-link" onClick={() => openMember(member, 'manage')}>Manage access</button>}
          </div> : <>
            <PermissionRows value={permissionTab === 'received' ? member.mine?.permissions ?? noAccess : shared} />
            {permissionTab === 'received'
              ? <p className="fc-readonly"><LockKeyhole />Only the account owner can change these permissions.</p>
              : <button type="button" className="fc-access-link" onClick={() => openMember(member, 'manage')}>Manage access</button>}
          </>}
        </div>
      </Modal>}
      {member?.theirs && dialog === 'manage' && <Modal key="manage-access" title="Manage access" subtitle={member.name} close={close}>
        <form className="fc-v6-body fc-access-editor" onSubmit={saveAccess}>
          <div className="fc-share-context"><span className="fc-icon-tile"><ShieldCheck /></span>
            <div><strong>Personal account</strong><p>Choose what this connection can access.</p></div></div>
          <label className="fc-level">Access level<select value={accessLevel} onChange={event => {
            const level = accessLevels.find(item => item.key === event.target.value);
            setAccessLevel(event.target.value);
            if (level) setEditing({ ...level.permissions, lending: false, manage_connections: editing.manage_connections });
          }}>
            {accessLevels.map(level => <option key={level.key} value={level.key}>{level.label}</option>)}
            <option value="custom">Custom</option>
          </select></label>
          <PermissionRows value={editing} change={next => {
            setEditing(next);
            setAccessLevel(accessLevels.find(level => samePermissions(level.permissions, next))?.key ?? 'custom');
          }} />
          {editing.delete && !shared.delete && <p className="fc-feedback">This connection will be able to delete transactions in your personal account.</p>}
          {error && <p className="fc-feedback">{error}</p>}
          <footer className="fc-editor-actions">
            <button type="button" className="fc-button fc-outline" disabled={busy} onClick={() => openDialog('permissions')}>Cancel</button>
            <button type="submit" className="fc-button fc-primary" disabled={busy || !dirty}>Save changes</button>
          </footer>
        </form>
      </Modal>}
      {member?.theirs && dialog === 'disconnect' && <Modal title="Disconnect account" subtitle={member.name} close={close}>
        <div className="fc-v6-body"><p>This removes the access you granted {member.name} to your personal account.{member.mine?.permissions.read && ` You’ll keep the access ${member.name} shared with you.`}</p>
          <footer className="fc-editor-actions">
            <button type="button" className="fc-button fc-outline" onClick={close} disabled={busy}>Cancel</button>
            <button type="button" className="fc-button fc-danger" onClick={() =>
              run(() => revokeFamilyConnection(member.theirs!.id), 'Account disconnected.', true)} disabled={busy}>Disconnect</button>
          </footer>
        </div>
      </Modal>}
      {dialog === 'connect' && <Modal title="Connect account" close={close}>
        <form className="fc-connect-form" onSubmit={onConnect}>
          {review ? <PermissionPresets value={permissions} change={setPermissions} preset={preset} onPreset={setPreset} /> : <>
            <fieldset className="fc-connect-options" aria-label="Connection direction">
              {[
                { key: 'access', title: 'Access another account', copy: "Request permission to view or manage a family member's account.", icon: LogIn },
                { key: 'share', title: 'Share my account', copy: 'Allow a family member to view or manage your account.', icon: UserPlus },
              ].map(({ key, title, copy, icon: Icon }) => (
                <label key={key} className={`fc-card fc-choice${direction === key ? ' is-selected' : ''}`}>
                  <Icon /><span><strong>{title}</strong><small>{copy}</small></span>
                  <input type="radio" name="direction" checked={direction === key} onChange={() => setDirection(key as FamilyDirection)} />
                  <span className="fc-choice-mark">{direction === key && <CheckCircle2 />}</span>
                </label>
              ))}
            </fieldset>
            <label className="fc-email">Family member’s email<input type="email" value={email} onChange={event => setEmail(event.target.value)} placeholder="name@gmail.com" autoComplete="email" required /></label>
            <p>{selfRequest ? 'Use a different account’s email.' : direction === 'access' ? 'They will receive a request for access to their account.' : 'They will receive an invitation to access your account.'}</p>
          </>}
          {error && <p className="fc-feedback">{error}</p>}
          <button type="submit" className="fc-button fc-solid" disabled={busy || !validEmail || (review && !permissions.read)}>
            {review ? 'Send invitation' : direction === 'access' ? 'Continue request' : 'Continue invitation'}
          </button>
        </form>
      </Modal>}
    </main>
  );
}

export function mountFamilyConnect(container: HTMLElement, options: Options) {
  const host = container.querySelector<HTMLElement>('.fc-workspace')!;
  const root = createRoot(host);
  let pending: Promise<FamilyDirectory> | undefined;
  let directory: FamilyDirectory | undefined;
  const loadDirectory = () => pending ??= getFamilyDirectory().then(result => {
    directory = result;
    return result;
  }).finally(() => { pending = undefined; });
  let entry = { visible: false };
  const render = () => root.render(<FamilyPage options={options} entry={entry} loadDirectory={loadDirectory} />);
  render();
  void loadDirectory().catch(() => {});
  return {
    show(visible: boolean) { entry = { visible }; render(); },
    refreshProfile: render,
    members() { return directory ? familyMembers(directory, options.actorId) : undefined; },
    refreshMembers: loadDirectory,
    dispose() { root.unmount(); },
  };
}


function RequestReview({ request, name, done }: {
  request: FamilyRequest; name: string; done: (accepted: boolean) => void;
}) {
  const [value, setValue] = useState(viewOnly);
  const [preset, setPreset] = useState('view');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const share = request.direction === 'share';
  const accept = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (!share && value.delete && !await confirmStageAction({ title: 'Allow transaction deletion?', message: 'This member will be able to delete permitted transactions in your account.', confirmLabel: 'Allow deletion', destructive: true })) return;
      await respondToFamilyRequest(request.id, 'approve', share ? undefined : value);
      done(true);
    } catch (problem) {
      const message = problem instanceof FamilyAccessError && problem.status === 403 ? 'Access denied'
        : problem instanceof Error ? problem.message : 'Could not accept. Try again.';
      setError(message);
      showSignatureToast(document.body, message, false);
    } finally { setBusy(false); }
  };
  return <Modal title={share ? 'Review invitation' : 'Review access'} close={() => { if (!busy) done(false); }}>
    {share ? <p>{name} offered {permissionSummary(request.requested_permissions).toLowerCase()} access to their account.</p>
      : <PermissionPresets value={value} change={setValue} preset={preset} onPreset={setPreset} />}
    {error && <p className="fc-feedback">{error}</p>}
    <button type="button" className="fc-button fc-primary" disabled={busy || !share && !value.read} onClick={() => void accept()}>Accept connection</button>
  </Modal>;
}

export function reviewFamilyRequest(request: FamilyRequest, name: string): Promise<boolean> {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  return new Promise(resolve => {
    root.render(<RequestReview request={request} name={name} done={accepted => {
      queueMicrotask(() => { root.unmount(); host.remove(); resolve(accepted); });
    }} />);
  });
}
