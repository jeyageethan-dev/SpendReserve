import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FamilyAccountPanel } from '../components/FamilyAccountPanel';
import { TransactionModal } from '../components/TransactionModal';
import { formatCurrency, sanitizeTransactions } from '../lib/calculations';
import {
  fetchFamilyProjection, FamilyAccessError, performDelegatedTransaction,
  queryFamilyAssistant, type FamilyAssistantQuery, type FamilyProjection,
  type DelegatedTransactionOperation,
} from '../lib/familyAccess';
import type { LendItem, Transaction } from '../types/finance';
import panelStyles from '../index.css?inline';

type PendingWrite = {
  key: string; ownerId: string; operation: DelegatedTransactionOperation;
  revision: number; requestId: string; transaction?: Record<string, unknown>; id?: string;
};

function ConnectedAccounts({ actorId, dialog }: { actorId: string; dialog: HTMLDialogElement }) {
  const [projection, setProjection] = useState<FamilyProjection | null>(null);
  const [editing, setEditing] = useState<Transaction | 'new' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Transaction | null>(null);
  const [notice, setNotice] = useState('');
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const target = useRef<string | null>(null);
  const version = useRef(0);
  const writing = useRef(false);
  const pending = useRef<PendingWrite | null>(null);
  const leave = (message = '') => {
    target.current = null;
    version.current++;
    setProjection(null);
    setSummary('');
    setEditing(null);
    setConfirmDelete(null);
    setNotice(message);
  };
  useEffect(() => () => { version.current++; target.current = null; }, []);

  const select = async (ownerId: string) => {
    if (writing.current) return;
    const selection = ++version.current;
    target.current = ownerId;
    setProjection(null);
    setNotice('Checking account access…');
    setSummary('');
    try {
      const next = await fetchFamilyProjection(ownerId);
      if (version.current !== selection) return;
      if (next.owner_id !== ownerId || !next.permissions?.read) throw Error('The account is unavailable.');
      setProjection(next);
      setNotice('');
    } catch (error) {
      if (version.current === selection) leave(error instanceof Error ? error.message : 'Unable to open that account.');
    }
  };

  const ownerId = projection?.owner_id;
  useEffect(() => {
    if (!ownerId) return;
    const selection = version.current;
    let checking = false;
    const check = async () => {
      if (checking || writing.current || !dialog.open || document.hidden) return;
      checking = true;
      try {
        const next = await fetchFamilyProjection(ownerId);
        if (version.current === selection && (!next.permissions?.read || next.owner_id !== ownerId)) {
          leave('Access to this account has ended.');
        } else if (version.current === selection) {
          // Keep the revision visible when a transaction form is already open.
          setProjection(current => {
            if (version.current !== selection) return current;
            return editing || confirmDelete || writing.current
              ? (current ? { ...current, permissions: next.permissions } : current)
              : next;
          });
        }
      } catch (error) {
        if (version.current === selection && error instanceof FamilyAccessError && [401, 403].includes(error.status)) {
          leave('Access to this account has ended.');
        }
      } finally {
        checking = false;
      }
    };
    const timer = window.setInterval(() => void check(), 4000);
    return () => window.clearInterval(timer);
  }, [ownerId, dialog, editing, confirmDelete]);

  const write = async (operation: DelegatedTransactionOperation, transaction?: Record<string, unknown>, id?: string) => {
    if (!projection?.permissions?.[operation] || writing.current || !ownerId || target.current !== ownerId) return false;
    const revision = Number(projection.workspace.updatedAt);
    if (!Number.isSafeInteger(revision)) return false;
    const { time: _generatedTime, ...stable } = transaction || {};
    const key = JSON.stringify([ownerId, operation, id, stable]);
    if (pending.current && pending.current.key !== key) {
      setNotice('Retry the unconfirmed transaction before making a different change.');
      return false;
    }
    const action = pending.current || { key, ownerId, operation, revision, requestId: crypto.randomUUID(), transaction, id };
    pending.current = action;
    const selection = version.current;
    writing.current = true;
    setBusy(true);
    try {
      const next = await performDelegatedTransaction(
        action.ownerId, action.operation, action.revision, action.requestId, action.transaction, action.id,
      );
      pending.current = null;
      if (version.current !== selection || next.owner_id !== ownerId) return false;
      setProjection(next);
      setEditing(null);
      setConfirmDelete(null);
      setNotice(operation === 'delete' ? 'Transaction deleted.' : 'Transaction saved.');
      return true;
    } catch (error) {
      if (error instanceof FamilyAccessError && error.status < 500) pending.current = null;
      if (version.current !== selection) return false;
      setNotice(error instanceof Error ? error.message : 'Could not confirm the transaction.');
      if (error instanceof FamilyAccessError && [401, 403].includes(error.status)) {
        leave('Access to this account has ended.');
      } else if (error instanceof FamilyAccessError && error.status === 409) {
        setEditing(null);
        setConfirmDelete(null);
        writing.current = false;
        await select(ownerId);
        if (target.current === ownerId) setNotice('The ledger changed. Review the latest records before trying again.');
      }
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };

  const ask = async (query: FamilyAssistantQuery) => {
    if (!ownerId || !projection?.permissions?.dashboard) return;
    const selection = version.current;
    try {
      const answer = await queryFamilyAssistant(ownerId, query);
      if (selection === version.current) setSummary(JSON.stringify(answer.result, null, 2));
    } catch (error) {
      if (selection === version.current) setNotice(error instanceof Error ? error.message : 'Summary unavailable.');
    }
  };
  const rows = sanitizeTransactions((projection?.workspace.transactions || []) as Transaction[]);
  const lends = (projection?.workspace.lendItems || []) as LendItem[];
  const currency = projection?.workspace.currency || 'LKR';
  return (
    <div className="p-4 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 id="native-family-title" className="text-base font-bold">Family Connect</h2>
        <button type="button" onClick={() => dialog.close()} aria-label="Close Family Connect">Close</button>
      </div>
      <FamilyAccountPanel nativeWorkspace currentUserId={actorId} activeOwnerId={ownerId}
        onSwitch={id => void select(id)} onExit={() => leave()} />
      {notice && <p className="text-sm" role="status">{notice}</p>}
      {projection && (
        <section className="rounded-2xl border border-slate-200 p-4 space-y-3" aria-label="Connected ledger">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-bold">{projection.workspace.profile.name || 'Connected account'}</h3>
            <button type="button" onClick={() => leave()}>Return to my account</button>
          </div>
          <div className="flex flex-wrap gap-3">
            {projection.permissions?.create && <button type="button" onClick={() => setEditing('new')}>Add transaction</button>}
            {projection.permissions?.dashboard && (
              <>
                <button type="button" onClick={() => void ask('spending')}>Spending summary</button>
                <button type="button" onClick={() => void ask('last_activity')}>Last activity</button>
                <button type="button" onClick={() => void ask('transactions')}>Recent transactions</button>
              </>
            )}
          </div>
          {summary && <pre className="whitespace-pre-wrap text-xs">{summary}</pre>}
          {!rows.length && <p>No transactions to show.</p>}
          <ul className="divide-y divide-slate-200">
            {rows.map(row => (
              <li key={row.id} className="py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>{row.notes || row.category} · {row.date}</span>
                  <span>{formatCurrency(row.amount, currency)}</span>
                </div>
                <div className="flex gap-3">
                  {projection.permissions?.edit && <button type="button" aria-label={'Edit ' + (row.notes || row.category)} onClick={() => setEditing(row)}>Edit</button>}
                  {projection.permissions?.delete && <button type="button" aria-label={'Delete ' + (row.notes || row.category)} onClick={() => setConfirmDelete(row)}>Delete</button>}
                </div>
              </li>
            ))}
          </ul>
          {confirmDelete && (
            <div className="rounded-xl border border-slate-200 p-3" role="alert">
              <p>Delete {confirmDelete.notes || confirmDelete.category}?</p>
              <button type="button" disabled={busy} onClick={() => void write('delete', undefined, confirmDelete.id)}>Confirm deletion</button>
              <button type="button" disabled={busy} onClick={() => setConfirmDelete(null)}>Cancel</button>
            </div>
          )}
          {lends.length > 0 && <section aria-label="Lend and borrow">
            <h4 className="font-bold">Lend &amp; borrow</h4>
            <ul>{lends.map(item => <li key={item.id}>{item.personName} · {formatCurrency(item.amount, currency)} · {item.status}</li>)}</ul>
          </section>}
        </section>
      )}
      {editing && <TransactionModal isOpen currency={currency}
        editingTransaction={editing === 'new' ? null : editing}
        onClose={() => { if (!writing.current) setEditing(null); }}
        onSave={data => {
          const { sendSmsTo: _notification, receiptImage: _attachment, ...transaction } = data;
          return write(data.id ? 'edit' : 'create', transaction, data.id);
        }} />}
    </div>
  );
}

export function mountNativeFamilyAccess(actorId: string) {
  const dialog = document.createElement('dialog');
  dialog.setAttribute('aria-label', 'Family Connect');
  Object.assign(dialog.style, {
    padding: '0', width: 'min(640px, calc(100vw - 24px))', maxHeight: 'calc(100dvh - 40px)',
    border: '1px solid var(--sr-line, #cbd8d0)', borderRadius: '18px',
    background: 'var(--sr-panel, Canvas)', color: 'CanvasText', overflow: 'auto',
  });
  const container = document.createElement('div');
  dialog.append(container);
  const shadow = container.attachShadow({ mode: 'open' });
  const css = document.createElement('style');
  css.textContent = panelStyles + '\n:host {font-family:inherit} button:not([disabled]) { cursor:pointer; }';
  const host = document.createElement('div');
  shadow.append(css, host);
  document.body.append(dialog);
  const root = createRoot(host);
  root.render(<ConnectedAccounts actorId={actorId} dialog={dialog} />);
  return {
    open() {
      host.classList.toggle('dark', document.documentElement.classList.contains('dark'));
      if (!dialog.open) dialog.showModal();
    },
    dispose() { root.unmount(); dialog.remove(); },
  };
}
