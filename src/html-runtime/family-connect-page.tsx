import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowLeft, ArrowLeftRight, ArrowRight, Check, CheckCircle2, ChevronRight, Eye,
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
  actorName: string;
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

function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { if (element?.open) element.close(); };
  }, []);
  return (
    <dialog className="fc-dialog fc-theme" ref={dialog} aria-label={title} onCancel={event => { event.preventDefault(); close(); }}>
      <header className="fc-header"><h2>{title}</h2><button className="fc-icon" type="button" aria-label="Close" onClick={close}><X /></button></header>
      {children}
    </dialog>
  );
}

const toggles = [
  ['read', 'View financial records'], ['create', 'Add transactions'],
  ['edit', 'Edit transactions'], ['delete', 'Delete transactions'],
  ['lending', 'View lending and borrowing'],
] as const;

function PermissionToggles({ value, change }: { value: FamilyPermissions; change: (next: FamilyPermissions) => void }) {
  return <div className="fc-toggles">{toggles.map(([key, label]) => (
    <label key={key}>{label}<span className="fc-toggle-control"><input type="checkbox" role="switch" checked={Boolean(value[key])} disabled={key !== 'read' && !value.read}
      onChange={event => change(key === 'read' && !event.target.checked
        ? { ...value, read: false, create: false, edit: false, delete: false, lending: false }
        : { ...value, [key]: event.target.checked })} /><span className="fc-toggle-track" aria-hidden="true" /></span></label>
  ))}</div>;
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
    <header className="fc-header"><h1><button className="fc-icon" type="button" aria-label="Back" onClick={back}><ArrowLeft /></button>Family Connect</h1></header>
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

function FamilyPage({ options, entry, updateDirectory }: {
  options: Options;
  entry: { visible: boolean; tab: 'overview' | 'incoming'; requestId?: string };
  updateDirectory: (data: FamilyDirectory) => void;
}) {
  const [directory, setDirectory] = useState<FamilyDirectory>();
  const [screen, setScreen] = useState<'overview' | 'incoming' | 'sent' | 'activity' | 'member'>(entry.tab);
  const [memberId, setMemberId] = useState('');
  const [editing, setEditing] = useState<FamilyPermissions>();
  const [dialog, setDialog] = useState<'connect' | FamilyRequest | null>(null);
  const [direction, setDirection] = useState<FamilyDirection>('access');
  const [email, setEmail] = useState('');
  const [permissions, setPermissions] = useState<FamilyPermissions>(viewOnly);
  const [preset, setPreset] = useState('view');
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const inFlight = useRef(false);
  const openedRequest = useRef<string | undefined>(undefined);
  const main = useRef<HTMLElement>(null);
  const refresh = async () => {
    const request = ++sequence.current;
    const result = await getFamilyDirectory();
    if (request !== sequence.current) return;
    setDirectory(result);
    updateDirectory(result);
    options.visited();
  };

  useEffect(() => {
    if (!entry.visible) { openedRequest.current = undefined; sequence.current++; setDialog(null); return; }
    setScreen(entry.tab);
    setError('');
    void refresh().catch(() => setError('Could not load Family Connect. Try again.'));

    return () => { sequence.current++; };
  }, [entry]);
  useEffect(() => {
    main.current?.closest('.fc-workspace')?.scrollTo({ top: 0 });
  }, [screen]);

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
      else if (main.current) showSignatureToast(main.current, message, false, denied ? 'warning' : 'error');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const run = (operation: () => Promise<unknown>, success?: string, close?: boolean) => { void act(operation, success, close); };
  const startConnect = () => {
    setEmail(''); setDirection('access'); setPermissions(viewOnly); setPreset('view'); setReview(false); setError(''); setDialog('connect');
  };
  const close = () => { if (!busy) { setDialog(null); setError(''); } };
  const changeScreen = (next: typeof screen) => { setError(''); setScreen(next); };
  const goBack = () => screen === 'overview' ? options.back() : changeScreen('overview');
  const select = (member: FamilyMember) => run(() => options.switchAccount(member));
  const members = directory ? familyMembers(directory, options.actorId) : [];
  const pending = directory?.requests.filter(request => request.status === 'pending') ?? [];
  const incoming = pending.filter(request => requestSender(request) !== options.actorId);
  const receipts = directory?.sent ?? [];
  useEffect(() => {
    if (!entry.visible || !entry.requestId || openedRequest.current === entry.requestId) return;
    const selected = incoming.find(request => request.id === entry.requestId);
    if (selected) {
      openedRequest.current = entry.requestId;
      setPermissions(viewOnly); setPreset('view'); setDialog(selected);
    }
  }, [entry.visible, entry.requestId, directory]);
  const sent = receipts.filter(request => request.status === 'pending');
  const legacySent = pending.filter(request => requestSender(request) === options.actorId);
  const member = members.find(candidate => candidate.id === memberId) ?? members[0];
  const draftPermissions = editing ?? member?.theirs?.permissions ?? viewOnly;
  const actorName = options.actorName || 'Personal account';
  const title = screen === 'member' ? 'Account access' : screen === 'incoming' ? 'Notifications' : screen === 'sent' ? 'Sent requests' : screen === 'activity' ? 'Connection activity' : 'Family Connect';
  const firstVisit = directory && screen === 'overview' && !directory.connections.length && !directory.requests.length && !receipts.length;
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

  return (
    <main className="fc-page fc-theme" ref={main}>
      {firstVisit ? <FirstVisit connect={startConnect} back={goBack} /> : (
        <header className="fc-header">
          <h1>{screen !== 'overview' && <button className="fc-icon" type="button" aria-label="Back" onClick={goBack}><ArrowLeft /></button>}{title}</h1>
          {screen === 'overview' && <button className="fc-button fc-primary" type="button" onClick={startConnect}><Plus />Connect</button>}
          {screen === 'incoming' && <Inbox aria-hidden="true" />}
        </header>
      )}
      {!dialog && error && <div className="fc-feedback" role="alert">{error}{!directory && <button type="button" onClick={() => run(refresh)}>Retry</button>}</div>}

      {!directory && !error && <p className="fc-feedback" role="status">Loading Family Connect…</p>}
      {directory && screen === 'overview' && !firstVisit && <>
        <section className="fc-card fc-personal">
          <Avatar name={actorName} />
          <div><h2>{actorName}</h2><p>Personal account</p></div>
          {!options.selected() ? <span className="fc-active"><i />Active</span> : <button className="fc-button fc-outline" onClick={() => select({ id: options.actorId, name: actorName })} disabled={busy}>Return to personal</button>}
        </section>
        {incoming.length > 0 && <button className="fc-card fc-request-link" type="button" onClick={() => changeScreen('incoming')}>
          <span className="fc-icon-tile"><Inbox /></span><span><strong>Connection request</strong><small>Awaiting your approval</small></span>
          <span className="fc-count">{incoming.length}</span><ChevronRight />
        </button>}
      </>}
      {directory && screen === 'incoming' && <section className="fc-card fc-notifications" aria-label="Family Connect requests">
        {incoming.length === 0 && <p className="fc-empty">No requests awaiting approval.</p>}
        {incoming.map(request => <article key={request.id}>
          <span className="fc-notice-avatar"><Users /></span>
          <div><h2>{request.direction === 'share' ? 'Family Connect invitation' : 'Family Connect request'}</h2>
            <p>{nameOf(requestSender(request))} {request.direction === 'share' ? 'invited you to access their account.' : 'requested access to your account.'}</p>
            <small>{new Date(request.created_at).toLocaleDateString()}</small>
            <div className="fc-action-pair">
              <button className="fc-button fc-primary fc-round" onClick={() => { setPermissions(viewOnly); setPreset('view'); setError(''); setDialog(request); }} disabled={busy}>Accept</button>
              <button className="fc-button fc-outline fc-round" onClick={() => run(() => respondToFamilyRequest(request.id, 'decline'), 'Request declined.')} disabled={busy}>Decline</button>
            </div>
          </div>
        </article>)}
      </section>}
      {directory && (screen === 'sent' || screen === 'activity') && <section className="fc-card fc-manage">
        {(screen === 'sent' ? legacySent : directory.requests).map(request => {
          const other = request.owner_id === options.actorId ? request.requester_id : request.owner_id;
          return <div className="fc-history-row" key={request.id}><span><strong>{nameOf(other)}</strong><small>{request.direction === 'share' ? 'Share account' : 'Access request'} · {request.status}</small></span>
            {screen === 'sent' && <button className="fc-button fc-outline" onClick={() => run(() => respondToFamilyRequest(request.id, 'cancel'), 'Request cancelled.')} disabled={busy}>Cancel request</button>}
          </div>;
        })}
        {screen === 'activity' && directory.connections.filter(connection => connection.status !== 'active').map(connection =>
          <div className="fc-history-row" key={connection.id}><span><strong>{nameOf(connection.owner_id === options.actorId ? connection.member_id : connection.owner_id)}</strong><small>Disconnected</small></span></div>)}
        {(screen === 'sent' ? sent : receipts).map(request => <div className="fc-history-row" key={request.id}>
          <span><strong>{request.target_email}</strong><small>{request.direction === 'share' ? 'Share account' : 'Access request'} · {request.status}</small></span>
          {screen === 'sent' && <button className="fc-button fc-outline" onClick={() => run(() => respondToFamilyRequest(request.id, 'cancel'), 'Request cancelled.')} disabled={busy}>Cancel request</button>}
        </div>)}
        {screen === 'sent' && sent.length + legacySent.length === 0 && <p className="fc-empty">No pending sent requests.</p>}
        {screen === 'activity' && !directory.requests.length && !receipts.length && directory.connections.every(connection => connection.status === 'active') && <p className="fc-empty">No recent connection activity.</p>}
      </section>}
      {(screen === 'overview' && directory && !firstVisit || screen === 'member') && <div className={`fc-split${screen === 'member' ? ' fc-split-member' : ''}`}>
        <section className="fc-card fc-member-list">
          <div className="fc-heading"><h2>Connected accounts</h2><span>{members.length} {members.length === 1 ? 'member' : 'members'}</span></div>
          {members.length === 0 && <p className="fc-empty">No connected accounts yet.</p>}
          {members.map((connected, index) => <button type="button" key={connected.id} className="fc-member-row" aria-label={'Manage ' + connected.name}
            aria-pressed={member?.id === connected.id} onClick={() => {
              setMemberId(connected.id); setEditing(undefined);
              if (!matchMedia('(min-width: 900px)').matches) changeScreen('member');
            }}>
            <Avatar name={connected.name} index={index % 2 + 1} />
            <span><strong>{connected.name}</strong><small>{permissionSummary(connected.mine?.permissions)}</small></span>
            {options.selected() === connected.id ? <span className="fc-chip">Active</span> : <ChevronRight />}
          </button>)}
        </section>
        {member && <div className="fc-permission-panel">
          <header className="fc-card fc-personal"><Avatar name={member.name} />
            <div><h2>{member.name} · Account access</h2><p>Connected account</p></div>
            {member.mine?.permissions.read && (options.selected() === member.id
              ? <span className="fc-chip">Active account</span>
              : <button type="button" className="fc-button fc-outline" disabled={busy} onClick={() => select(member)}>Switch account <ArrowRight /></button>)}
          </header>
          <section className="fc-card fc-detail"><h2>My access to their account</h2>
            <dl className="fc-permission-list">{toggles.map(([key, label]) => {
              const allowed = Boolean(member.mine?.permissions.read && member.mine.permissions[key]);
              return <div key={key}><dt>{label}</dt><dd className={allowed ? 'fc-chip' : 'fc-permission-denied'}>{allowed ? 'Allowed' : 'Not granted'}</dd></div>;
            })}</dl>
          </section>
          <section className="fc-card fc-detail"><h2>Their access to my account</h2>
            {member.theirs ? <>
              <PermissionToggles value={draftPermissions} change={setEditing} />
              <footer className="fc-permission-actions">
                <button className="fc-button fc-danger" disabled={busy} onClick={() => {
                  void (async () => {
                    if (!await confirmStageAction({ title: 'Disconnect account?', message: `${member.name} will lose access to your account.`, confirmLabel: 'Disconnect', destructive: true })) return;
                    run(async () => { await revokeFamilyConnection(member.theirs!.id); setEditing(undefined); setScreen('overview'); }, 'Account disconnected.');
                  })();
                }}>Disconnect account</button>
                <button className="fc-button fc-primary" disabled={busy} onClick={() => { void (async () => {
                  if (draftPermissions.delete && !member.theirs!.permissions.delete &&
                    !await confirmStageAction({ title: 'Allow transaction deletion?', message: `${member.name} will be able to delete permitted transactions in your account.`, confirmLabel: 'Allow deletion', destructive: true })) return;
                  run(async () => {
                    await saveFamilyPermissions(member.theirs!.id, draftPermissions);
                  }, 'Permissions saved.');
                })(); }}>Save permissions</button>
              </footer>
            </> : <p>No access granted.</p>}
          </section>
        </div>}
      </div>}
      {directory && screen === 'overview' && !firstVisit && <div className="fc-card fc-manage">
          <button type="button" onClick={() => changeScreen('sent')}><Send />Sent requests<span>{sent.length + legacySent.length > 0 ? `${sent.length + legacySent.length} pending` : ''}</span><ChevronRight /></button>
          <button type="button" onClick={() => changeScreen('activity')}><History />Connection activity<span /><ChevronRight /></button>
        </div>}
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
          {error && <p className="fc-feedback" role="alert">{error}</p>}
          <button type="submit" className="fc-button fc-solid" disabled={busy || !validEmail || (review && !permissions.read)}>
            {review ? 'Send invitation' : direction === 'access' ? 'Continue request' : 'Continue invitation'}
          </button>
        </form>
      </Modal>}
      {dialog && dialog !== 'connect' && <Modal title={dialog.direction === 'access' ? 'Review access' : 'Review invitation'} close={close}>
        {dialog.direction === 'access'
          ? <PermissionPresets value={permissions} change={setPermissions} preset={preset} onPreset={setPreset} />
          : <p className="fc-feedback">{nameOf(dialog.owner_id)} offered {permissionSummary(dialog.requested_permissions).toLowerCase()} access to their account.</p>}
        {error && <p className="fc-feedback" role="alert">{error}</p>}
        <button type="button" className="fc-button fc-solid" disabled={busy || (dialog.direction === 'access' && !permissions.read)}
          onClick={() => { void (async () => {
            if (dialog.direction === 'access' && permissions.delete && !await confirmStageAction({ title: 'Allow transaction deletion?', message: 'This member will be able to delete permitted transactions in your account.', confirmLabel: 'Allow deletion', destructive: true })) return;
            run(() => respondToFamilyRequest(dialog.id, 'approve', dialog.direction === 'access' ? permissions : undefined), 'Connection accepted.', true);
          })(); }}>Accept connection</button>
      </Modal>}
    </main>
  );
}

export function mountFamilyConnect(container: HTMLElement, options: Options) {
  const host = container.querySelector<HTMLElement>('.fc-workspace')!;
  const root = createRoot(host);
  let directory: FamilyDirectory | undefined;
  return {
    show(visible: boolean, tab: 'overview' | 'incoming' = 'overview', requestId?: string) {
      root.render(<FamilyPage options={options} entry={{ visible, tab, requestId }} updateDirectory={value => { directory = value; }} />);
    },
    async members() {
      directory = await getFamilyDirectory();
      return familyMembers(directory, options.actorId);
    },
    dispose() { root.unmount(); },
  };
}
