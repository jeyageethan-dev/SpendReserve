import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const localDb = 'postgresql://postgres:postgres@127.0.0.1:55122/postgres';
const sql = (query) => execFileSync('psql', [localDb, '-Atq', '-v', 'ON_ERROR_STOP=1', '-c', query], { encoding: 'utf8' }).trim();
const localApi = 'http://127.0.0.1:55121';
const edge = 'http://127.0.0.1:55126';
const anon = process.env.ANON_KEY;
const service = process.env.SERVICE_ROLE_KEY;
assert(anon && service);

async function request(url, { token = anon, key = anon, method = 'POST', body, prefer } = {}) {
  const response = await fetch(url, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, apikey: key, ...(prefer ? { Prefer: prefer } : {}) },
    signal: AbortSignal.timeout(15000),
  });
  return { status: response.status, body: JSON.parse(await response.text() || 'null') };
}

async function createUser(label) {
  const email = 'fc13-general-' + label + '-' + randomUUID() + '@example.test';
  const password = randomUUID() + 'Ab1!';
  const created = await request(localApi + '/auth/v1/admin/users', {
    token: service, key: service, body: { email, password, email_confirm: true },
  });
  assert.ok(created.status < 300, 'Synthetic account creation failed');
  const session = await request(localApi + '/auth/v1/token?grant_type=password', { body: { email, password } });
  assert.equal(session.status, 200);
  return session.body;
}

const family = (actor, action, body = {}) => request(edge, {
  token: actor?.access_token ?? anon, body: { action, ...body },
});
const rest = (actor, path, body, method = 'POST') => request(localApi + '/rest/v1/' + path, {
  token: actor.access_token, body, method, prefer: 'return=representation',
});
const setRollout = (enabled) => sql(`update private.fc13_rollout set general_enabled = ${enabled} where singleton`);
const permissions = { read: true, create: true, edit: false, delete: false, lending: false };
const [owner, member] = await Promise.all([createUser('owner'), createUser('member')]);
const ownerId = owner.user.id;
const date = new Date().toISOString().slice(0, 10);
const ledger = {
  version: 1, updatedAt: 1, owner: owner.user.email, transactions: [], lendItems: [],
  categories: [], budgetConfig: {}, profile: { name: 'General rollout owner' },
};

assert.equal(sql("select has_table_privilege('authenticated','public.user_workspaces','update')"), 'f');
try {
  sql(`grant update on public.user_workspaces to authenticated;
    create policy fc13_test_legacy_owner_update on public.user_workspaces for update to authenticated
    using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));`);
  setRollout(false);
  assert.equal((await rest(owner, 'rpc/spenddesk_compare_save_v203', {
    p_user_id: ownerId, p_expected: null, p_next: ledger,
  })).body, 'saved');
  const legacyBefore = await rest(owner, 'user_workspaces?user_id=eq.' + ownerId, { workspace: ledger }, 'PATCH');
  assert.equal(legacyBefore.status, 200);
  assert.equal(legacyBefore.body.length, 1);
  assert.deepEqual(await family(member, 'availability'), { status: 200, body: { available: false } });
  setRollout(true);
  assert.equal((await family(null, 'availability')).status, 401);
  assert.deepEqual(await family(member, 'availability'), { status: 200, body: { available: true } });
  assert.equal((await family(member, 'projection', { owner_id: ownerId })).status, 403);
  assert.equal((await rest(member, 'rpc/fc13_verified_recipient', { p_email: owner.user.email })).status, 403);


  const fields = { direction: 'access', permissions };
  const unknown = await family(member, 'send_request', { ...fields, email: randomUUID() + '@example.test' });
  const known = await family(member, 'send_request', { ...fields, email: owner.user.email });
  assert.deepEqual(known, unknown);
  assert.deepEqual(known, { status: 200, body: { sent: true } });
  const inbox = (await family(owner, 'directory')).body;
  const id = inbox.requests.find((item) => item.requester_id === member.user.id).id;
  assert.equal((await family(member, 'respond_request', { request_id: id, decision: 'approve', permissions })).status, 403);
  assert.equal((await family(owner, 'respond_request', { request_id: id, decision: 'approve', permissions })).status, 200);

  const draft = { type: 'cash_expense', paymentMethod: 'Cash', amount: 10, date, category: 'Other', notes: 'Synthetic rollout' };
  const result = await family(member, 'delegated_transaction', {
    owner_id: ownerId, operation: 'create', request_id: randomUUID(), expected_updated_at: 1, transaction: draft,
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal((await rest(owner, 'rpc/spenddesk_compare_save_v203', {
    p_user_id: ownerId, p_expected: ledger, p_next: { ...ledger, updatedAt: 2 },
  })).body, 'conflict');
  const legacyWrite = await rest(owner, 'user_workspaces?user_id=eq.' + ownerId, { workspace: ledger }, 'PATCH');
  assert.equal(legacyWrite.status, 200);
  assert.deepEqual(legacyWrite.body, []);
  assert.equal((await family(member, 'projection', { owner_id: ownerId })).body.workspace.transactions.length, 1);

  const directory = (await family(owner, 'directory')).body;
  const connection = directory.connections.find((item) => item.member_id === member.user.id);
  assert.equal((await family(member, 'revoke', { connection_id: connection.id })).status, 403);
  assert.equal((await family(owner, 'revoke', { connection_id: connection.id })).status, 200);
  assert.equal((await family(member, 'projection', { owner_id: ownerId })).status, 403);
  const requests = await Promise.all(Array.from({ length: 30 }, () => family(member, 'send_request', {
    ...fields, email: randomUUID() + '@example.test',
  })));
  assert.equal(requests.filter((response) => response.status === 200).length, 28);
  assert.equal(requests.filter((response) => response.status === 429).length, 2);
  console.log('PASS general availability, recipient privacy, request limit, owner approval, CAS, isolation and revocation');
} finally {
  setRollout(false);
  sql('drop policy if exists fc13_test_legacy_owner_update on public.user_workspaces; revoke update on public.user_workspaces from authenticated;');
}
