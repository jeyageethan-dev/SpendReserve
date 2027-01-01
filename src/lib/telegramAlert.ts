import { Transaction, LendItem } from '../types/finance';
import { formatCurrency, formatDateToDisplayHeader } from './calculations';
import { getSupabase } from './supabase';

const cashTypeLabel = (tx: Pick<Transaction, 'type'>): string => {
  if (tx.type === 'cash_added') return 'Cash In';
  if (tx.type === 'card_expense') return 'Card Spend';
  return 'Cash Out';
};

const txDescription = (tx: Pick<Transaction, 'notes' | 'category'>): string =>
  (tx.notes || '').trim() || tx.category || 'No description';

export interface TelegramAlertPayload {
  chatId: string;
  title: string;
  message: string;
  createdAt?: number;
  /**
   * Outbox identity. Assigned the moment an alert is queued (write-ahead), so
   * the same alert can be located and removed after the server confirms
   * delivery, and a retry never duplicates it.
   */
  id?: string;
  /**
   * The transaction that produced this alert. Diagnostic only: deleting the
   * row does NOT cancel its alert - once queued, every alert is delivered,
   * because the alert announced the record at save time and the delete flow
   * must never silence it.
   */
  txId?: string;
}

export const generateTransactionTelegramAlert = (
  tx: Transaction,
  currency: string = 'Rs',
  currentBalance?: number
): TelegramAlertPayload => {
  const formattedAmt = formatCurrency(tx.amount, currency);
  const dateStr = tx.date || new Date().toISOString().split('T')[0];
  const timeStr = tx.time || new Date(tx.createdAt || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  const categoryStr = tx.category || 'Expense';
  const noteStr = tx.notes?.trim() || '';

  const lines: string[] = [];

  if (tx.type === 'cash_expense') {
    // 1. Cash Spent / Expenses
    const desc = noteStr ? `(${categoryStr} / ${noteStr})` : `(${categoryStr})`;
    const payment = tx.paymentMethod || 'Cash';
    lines.push(`Expense: ${formattedAmt} ${desc}`);
    lines.push(`Payment: ${payment}`);
    lines.push(`Date & Time: ${dateStr} at ${timeStr}`);
  } else if (tx.type === 'card_expense') {
    // 2. Card Spend
    const desc = noteStr ? `(${categoryStr} / ${noteStr})` : `(${categoryStr})`;
    const payment = tx.paymentMethod && tx.paymentMethod !== 'Cash' ? tx.paymentMethod : 'HDFC / Debit Card';
    lines.push(`Card Spend: ${formattedAmt} ${desc}`);
    lines.push(`Payment: ${payment}`);
    lines.push(`Date & Time: ${dateStr} at ${timeStr}`);
  } else {
    // 3. Cash Added / Income
    lines.push(`Cash Added to Wallet: ${formattedAmt}`);
    if (noteStr) {
      lines.push(`Notes: ${noteStr}`);
    }
    lines.push(`Date & Time: ${dateStr} at ${timeStr}`);
  }

  if (typeof currentBalance === 'number') {
    lines.push(`Current Balance: ${formatCurrency(currentBalance, currency)}`);
  }

  return {
    chatId: '',
    title: '[SpendDesk Alert]',
    message: lines.join('\n'),
    createdAt: Date.now(),
  };
};

export const generateDeletedTransactionTelegramAlert = (
  tx: Transaction,
  currency: string = 'Rs',
  updatedBalance?: number
): TelegramAlertPayload => {
  const lines = [
    '🗑️ TRANSACTION DELETED',
    '',
    `Type: ${cashTypeLabel(tx)}`,
    `Deleted Amount: ${formatCurrency(tx.amount, currency)}`,
    `Date: ${formatDateToDisplayHeader(tx.date || '')}`,
    `Description: ${txDescription(tx)}`,
  ];
  if (typeof updatedBalance === 'number') {
    lines.push(`Updated Balance: ${formatCurrency(updatedBalance, currency)}`);
  }

  return {
    chatId: '',
    title: '[SpendDesk Alert]',
    message: lines.join('\n'),
    createdAt: Date.now(),
  };
};

export const generateBulkDeletedTransactionsTelegramAlert = (
  txs: Transaction[],
  currency: string = 'Rs',
  updatedBalance?: number
): TelegramAlertPayload => {
  const count = txs.length;
  const total = txs.reduce((sum, tx) => sum + Math.abs(tx.amount || 0), 0);
  const lines = [
    '🗑️ TRANSACTIONS DELETED',
    '',
    `Deleted: ${count} transaction${count === 1 ? '' : 's'}`,
    `Deleted Amount: ${formatCurrency(total, currency)}`,
  ];
  txs.slice(0, 8).forEach((tx) => {
    lines.push(
      `• ${cashTypeLabel(tx)} ${formatCurrency(tx.amount, currency)} — ${txDescription(tx)}`
    );
  });
  if (txs.length > 8) {
    lines.push(`• …and ${txs.length - 8} more`);
  }
  if (typeof updatedBalance === 'number') {
    lines.push(`Updated Balance: ${formatCurrency(updatedBalance, currency)}`);
  }

  return {
    chatId: '',
    title: '[SpendDesk Alert]',
    message: lines.join('\n'),
    createdAt: Date.now(),
  };
};

export const generateLendTelegramAlert = (
  item: LendItem,
  currency: string = 'Rs',
  currentBalance?: number
): TelegramAlertPayload => {
  const formattedAmt = formatCurrency(item.amount, currency);
  const dateStr = item.date || new Date().toISOString().split('T')[0];
  const timeStr = new Date(item.createdAt || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  const person = item.personName?.trim() || 'Friend';

  const lines: string[] = [];

  const statusText = item.status === 'settled' ? 'settled' : (item.type === 'lent' ? 'Pending Return' : 'Pending Payback');

  if (item.type === 'lent') {
    // 4. Money Lended
    lines.push(`Money Lended: ${formattedAmt} (To: ${person})`);
    lines.push(`Status: ${statusText}`);
  } else {
    // 5. Money Borrowed
    lines.push(`Money Borrowed: ${formattedAmt} (From: ${person})`);
    lines.push(`Status: ${statusText}`);
  }

  lines.push(`Date & Time: ${dateStr} at ${timeStr}`);

  if (typeof currentBalance === 'number') {
    lines.push(`Current Balance: ${formatCurrency(currentBalance, currency)}`);
  }

  return {
    chatId: '',
    title: '[SpendDesk Alert]',
    message: lines.join('\n'),
    createdAt: Date.now(),
  };
};

export const generateLowBalanceTelegramAlert = (
  currentBalance: number,
  limit: number,
  currency: string = 'Rs'
): TelegramAlertPayload => {
  const lines = [
    'Warning: Low Balance Alert!',
    `Current Balance: ${formatCurrency(currentBalance, currency)}`,
    `Limit: Below ${formatCurrency(limit, currency)}`,
    'Note: Please top up your wallet soon to avoid low funds.',
  ];

  return {
    chatId: '',
    title: '[SpendDesk Alert]',
    message: lines.join('\n'),
    createdAt: Date.now(),
  };
};

const PENDING_TELEGRAM_ALERTS_KEY = 'spenddesk_pending_telegram_alerts_v1';
const alertScope = (email?: string | null) => email?.trim().toLowerCase() || '';
const outboxKey = (scope: string) => `${PENDING_TELEGRAM_ALERTS_KEY}_${scope}`;

export const getPendingTelegramAlerts = (email?: string | null): TelegramAlertPayload[] => {
  const scope = alertScope(email);
  if (!scope) return [];
  try {
    const raw = localStorage.getItem(outboxKey(scope));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

export const queueOfflineTelegramAlert = (payload: TelegramAlertPayload, email?: string | null): boolean => {
  const scope = alertScope(email);
  if (!scope) return false;
  try {
    const current = getPendingTelegramAlerts(scope);
    const id = payload.id || `tg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (current.some(alert => alert.id === id)) return true;
    current.push({ ...payload, id, createdAt: payload.createdAt || Date.now() });
    localStorage.setItem(outboxKey(scope), JSON.stringify(current));
    return true;
  } catch (error) {
    console.warn('Failed to queue offline Telegram alert:', error);
    return false;
  }
};

const removeFromOutbox = (scope: string, id?: string): void => {
  if (!id) return;
  try {
    const remaining = getPendingTelegramAlerts(scope).filter(alert => alert.id !== id);
    if (remaining.length) localStorage.setItem(outboxKey(scope), JSON.stringify(remaining));
    else localStorage.removeItem(outboxKey(scope));
  } catch {}
};

// A legacy unscoped outbox carries no verified owner. Leave its contents
// untouched and never attribute them to the next session on the device.
const flushes = new Map<string, Promise<number>>();
const inFlightIds = new Set<string>();

const deliverFor = async (scope: string, alert: TelegramAlertPayload) => {
  const client = getSupabase();
  const { data: { session } } = await client.auth.getSession();
  if (!session || alertScope(session.user.email) !== scope) return null;
  // Pin delivery to the verified session that owns this queue even if another
  // sign-in changes the client's default headers while this request starts.
  const { data, error } = await client.functions.invoke<{delivered?: boolean; suppressed?: boolean}>('telegram-alert', {
    body: alert,
    headers: { Authorization: `Bearer ${session.access_token}` },
  });
  if (error || (!data?.delivered && !data?.suppressed)) return null;
  removeFromOutbox(scope, alert.id);
  return { delivered: data.delivered === true, queued: false };
};

export const flushPendingTelegramAlerts = (email?: string | null): Promise<number> => {
  const scope = alertScope(email);
  if (!scope || (typeof navigator !== 'undefined' && !navigator.onLine)) return Promise.resolve(0);
  const existing = flushes.get(scope);
  if (existing) return existing;
  const flush = (async () => {
    let delivered = 0;
    for (const alert of getPendingTelegramAlerts(scope)) {
      const key = `${scope}:${alert.id}`;
      if (inFlightIds.has(key)) continue;
      inFlightIds.add(key);
      try {
        if ((await deliverFor(scope, alert))?.delivered) delivered++;
      } finally {
        inFlightIds.delete(key);
      }
    }
    return delivered;
  })().finally(() => { flushes.delete(scope); });
  flushes.set(scope, flush);
  return flush;
};

export const sendTelegramAlert = async (
  payload: TelegramAlertPayload, email?: string | null,
): Promise<{ delivered: boolean; queued: boolean }> => {
  const scope = alertScope(email);
  if (!scope) return { delivered: false, queued: false };
  // chatId may be empty in the deep-link flow: the backend resolves the
  // authenticated user's own linked chat server-side (and enforces the
  // per-user alerts toggle there).

  let cleanMessage = payload.message.trim();
  cleanMessage = cleanMessage.replace(/^(\*?\[?SpendDesk Alert\]?\*?\s*\n*)+/i, '').trim();

  const cleanPayload: TelegramAlertPayload = {
    ...payload,
    id: payload.id || `tg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    title: '[SpendDesk Alert]',
    message: cleanMessage,
    createdAt: payload.createdAt || Date.now(),
  };

  const queued = queueOfflineTelegramAlert(cleanPayload, scope);
  if (typeof navigator !== 'undefined' && !navigator.onLine) return { delivered: false, queued };

  const key = `${scope}:${cleanPayload.id}`;
  if (inFlightIds.has(key)) return { delivered: false, queued };
  inFlightIds.add(key);
  try {
    return await deliverFor(scope, cleanPayload) || { delivered: false, queued };
  } catch {
    return { delivered: false, queued };
  } finally {
    inFlightIds.delete(key);
  }
};
