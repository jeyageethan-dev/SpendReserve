import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { installBrowserStorage } from './helpers/browserStorage';
import type { CloudWorkspace } from '../src/lib/cloudWorkspace';
import { loadPendingSync, mergePendingWorkspace } from '../src/lib/pendingSync';

installBrowserStorage();

const {
  importFullBackupJson,
  loadKnownSpreadsheets,
  loadSheetTransactions,
  loadStoredDailyRefresh,
  loadStoredTransactions,
  loadStoredWebhookUrl,
  saveKnownSpreadsheet,
  saveLastUserEmail,
  loadDeletedTxIds,
  markTxIdDeleted,
  saveSheetTransactions,
  saveStoredDailyRefresh,
  saveStoredTransactions,
  saveStoredWebhookUrl,
} = await import('../src/lib/storage');

const { getPendingTelegramAlerts, queueOfflineTelegramAlert } = await import('../src/lib/telegramAlert');

const transaction = (id: string) => ({
  id,
  date: '2026-11-22',
  time: '09:00',
  type: 'cash_expense' as const,
  category: 'Food',
  amount: 120,
  paymentMethod: 'Cash' as const,
  notes: 'Lunch',
  createdAt: 1,
});

const backup = (id: string) => JSON.stringify({
  version: '3.0.0',
  exportedAt: '2026-11-22T00:00:00.000Z',
  transactions: [transaction(id)],
  lendItems: [],
  categories: [{ id: 'food', name: 'Food', iconName: 'Utensils', color: '#000000' }],
  budgetConfig: { monthlyBudget: 1000, lowCashThreshold: 100, dailySpendLimit: 200, notifyOnLimit: true },
  alertPhone: '',
});

test('daily refresh settings are account-scoped and a legacy setting is adopted only by its last owner', () => {
  localStorage.clear();
  saveStoredDailyRefresh(false, 'alice@example.com');

  assert.equal(loadStoredDailyRefresh('alice@example.com'), false);
  assert.equal(loadStoredDailyRefresh('bob@example.com'), true);

  localStorage.clear();
  localStorage.setItem('spenddesk_last_user_email_v1', 'alice@example.com');
  localStorage.setItem('spenddesk_daily_refresh', 'off');
  assert.equal(loadStoredDailyRefresh('alice@example.com'), false);
  assert.equal(loadStoredDailyRefresh('bob@example.com'), true);
});

test('a corrupted known-spreadsheet registry cannot block later sheet saves', () => {
  localStorage.clear();
  localStorage.setItem('spenddesk_known_spreadsheets_v2_alice@example.com', '{"bad":"shape"}');

  assert.deepEqual(loadKnownSpreadsheets('alice@example.com'), []);
  saveKnownSpreadsheet({ id: 'sheet-1', name: 'Spend Desk' }, 'alice@example.com');
  assert.deepEqual(loadKnownSpreadsheets('alice@example.com').map((sheet) => sheet.id), ['sheet-1']);
});

test('webhook settings and sheet caches remain private to the signed-in account', () => {
  localStorage.clear();
  saveStoredWebhookUrl('https://script.example/alice', 'alice@example.com');
  saveStoredWebhookUrl('https://script.example/bob', 'bob@example.com');
  saveSheetTransactions('same-sheet-id', [transaction('alice-only')], 'alice@example.com');
  saveSheetTransactions('same-sheet-id', [transaction('bob-only')], 'bob@example.com');

  assert.equal(loadStoredWebhookUrl('alice@example.com'), 'https://script.example/alice');
  assert.equal(loadStoredWebhookUrl('bob@example.com'), 'https://script.example/bob');
  assert.deepEqual(loadSheetTransactions('same-sheet-id', 'alice@example.com').map((item) => item.id), ['alice-only']);
  assert.deepEqual(loadSheetTransactions('same-sheet-id', 'bob@example.com').map((item) => item.id), ['bob-only']);
});

test('a legacy webhook is adopted only by its recorded owner', () => {
  localStorage.clear();
  localStorage.setItem('spenddesk_last_user_email_v1', 'alice@example.com');
  localStorage.setItem('money_tracker_webhook_url_v2', 'https://script.example/legacy-alice');

  assert.equal(loadStoredWebhookUrl('alice@example.com'), 'https://script.example/legacy-alice');
  assert.equal(loadStoredWebhookUrl('bob@example.com'), '');
});

test('switching sign-in preserves attributed settings and does not claim unowned legacy settings', () => {
  localStorage.clear();
  localStorage.setItem('money_tracker_webhook_url_v2', 'https://script.example/unowned');
  saveLastUserEmail('bob@example.com');
  assert.equal(loadStoredWebhookUrl('bob@example.com'), '');
  assert.equal(localStorage.getItem('money_tracker_webhook_url_v2'), 'https://script.example/unowned');

  localStorage.clear();
  localStorage.setItem('spenddesk_last_user_email_v1', 'alice@example.com');
  localStorage.setItem('money_tracker_webhook_url_v2', 'https://script.example/alice');
  saveLastUserEmail('bob@example.com');
  assert.equal(loadStoredWebhookUrl('bob@example.com'), '');
  assert.equal(loadStoredWebhookUrl('alice@example.com'), 'https://script.example/alice');
});

test('offline Telegram outboxes are account-scoped', () => {
  localStorage.clear();
  queueOfflineTelegramAlert({ id: 'alice-alert', title: 'SpendDesk', message: 'Alice private alert', chatId: '1', createdAt: 1 }, 'alice@example.com');
  queueOfflineTelegramAlert({ id: 'bob-alert', title: 'SpendDesk', message: 'Bob private alert', chatId: '2', createdAt: 2 }, 'bob@example.com');

  assert.deepEqual(getPendingTelegramAlerts('alice@example.com').map((alert) => alert.id), ['alice-alert']);
  assert.deepEqual(getPendingTelegramAlerts('bob@example.com').map((alert) => alert.id), ['bob-alert']);
  assert.deepEqual(getPendingTelegramAlerts().map((alert) => alert.id), []);
});

test('invalid JSON backup never overwrites an existing account ledger', () => {
  localStorage.clear();
  saveStoredTransactions([transaction('keep')], 'alice@example.com');

  const result = importFullBackupJson(JSON.stringify({ transactions: [{ id: 'missing-required-fields' }], lendItems: [] }), 'alice@example.com');

  assert.equal(result.success, false);
  assert.deepEqual(loadStoredTransactions('alice@example.com').map((item) => item.id), ['keep']);
});

test('valid JSON backup restores a complete validated snapshot for only its account', () => {
  localStorage.clear();
  saveStoredTransactions([transaction('bob-keeps-this')], 'bob@example.com');

  const result = importFullBackupJson(backup('alice-restored'), 'alice@example.com');

  assert.equal(result.success, true);
  assert.equal(result.backup?.transactions[0].id, 'alice-restored');
  assert.deepEqual(loadStoredTransactions('alice@example.com').map((item) => item.id), ['alice-restored']);
  assert.deepEqual(loadStoredTransactions('bob@example.com').map((item) => item.id), ['bob-keeps-this']);
});

test('restoring a ledger preserves other accounts and updates only its own deletion markers', () => {
  localStorage.clear();
  const scope = 'alice@example.com';
  saveStoredTransactions([transaction('replaced')], scope);
  markTxIdDeleted('alice-restored', scope);
  markTxIdDeleted('separate-archive', scope);
  markTxIdDeleted('bob-marker', 'bob@example.com');
  assert.equal(importFullBackupJson(backup('alice-restored'), scope).success, true);
  assert.deepEqual([...loadDeletedTxIds(scope)].sort(), ['replaced', 'separate-archive']);
  assert.deepEqual([...loadDeletedTxIds('bob@example.com')], ['bob-marker']);
});

test('reconnecting after restore replaces a confirmed ledger and unmarks restored records', () => {
  localStorage.clear();
  const scope = 'alice@example.com';
  const local = importFullBackupJson(backup('restored'), scope);
  assert.equal(local.success, true);
  if (!local.success) throw new Error(local.message);
  const snapshot: CloudWorkspace = { ...local.backup, version: 1, updatedAt: 10, owner: scope,
    profile: { name: '', email: scope, avatar: null }, activeSheet: null,
    telegramAlertConfig: { enabled: false, chatId: '' }, currency: 'LKR' };
  const confirmed = { ...snapshot, transactions: [transaction('replaced')], deletedTxIds: ['restored', 'unrelated'] };
  const merged = mergePendingWorkspace(confirmed, snapshot, loadPendingSync(scope), 11);
  assert.deepEqual(merged.transactions.map(row => row.id), ['restored']);
  assert.deepEqual(merged.deletedTxIds?.sort(), ['replaced', 'unrelated']);
});

test('a duplicate transaction or an impossible calendar day is rejected without writing', () => {
  localStorage.clear();
  const scope = 'alice@example.com';
  saveStoredTransactions([transaction('keep')], scope);
  const fixture = JSON.parse(backup('incoming'));
  for (const transactions of [[transaction('duplicate'), transaction('duplicate')],
    [{ ...transaction('invalid-date'), date: '2026-02-31' }]]) {
    assert.equal(importFullBackupJson(JSON.stringify({ ...fixture, transactions }), scope).success, false);
    assert.deepEqual(loadStoredTransactions(scope).map(row => row.id), ['keep']);
  }
});

test('a storage write failure rolls a restore back to the prior ledger', () => {
  const values = new Map<string, string>();
  let failOnce = true;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (failOnce && key.includes('lend_items')) {
          failOnce = false;
          throw new Error('QuotaExceededError');
        }
        values.set(key, String(value));
      },
      removeItem: (key: string) => values.delete(key),
      clear: () => values.clear(),
      key: (index: number) => Array.from(values.keys())[index] ?? null,
      get length() { return values.size; },
    },
  });
  values.set('money_tracker_transactions_v2_alice@example.com', JSON.stringify([transaction('keep')]));

  const result = importFullBackupJson(backup('restore-attempt'), 'alice@example.com');

  assert.equal(result.success, false);
  assert.deepEqual(loadStoredTransactions('alice@example.com').map((item) => item.id), ['keep']);
  installBrowserStorage();
});

test('reliability copy does not promise sign-in-free access or a connected Sheets backup', () => {
  const help = readFileSync(new URL('../src/components/AuthHelpModal.tsx', import.meta.url), 'utf8');
  const sheets = readFileSync(new URL('../src/components/SheetManagerView.tsx', import.meta.url), 'utf8');

  assert.doesNotMatch(help, /No Sign-In Required/);
  assert.match(help, /Sign in is required to open the app/);
  assert.match(sheets, /Sheets sync is optional/);
  assert.match(sheets, /records remain in this browser and can sync to your SpendReserve account/);
});
