import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const root = 'http://127.0.0.1:55120';
const anon = process.env.ANON_KEY || process.env.PUBLISHABLE_KEY;
const service = process.env.SERVICE_ROLE_KEY;
assert(anon && service);
const run = randomUUID();
const date = new Date().toISOString().slice(0, 10);
const results = [];
const spec = async (name, fn) => {
  try {
    const detail = await fn();
    results.push({ name, status: 'PASS', detail });
  } catch (error) {
    results.push({ name, status: 'FAIL', detail: error.message });
  }
  console.log(JSON.stringify(results.at(-1)));
};

async function request(path, { jwt = anon, key = anon, method = 'GET', body, prefer } = {}) {
  const headers = { apikey: key, Authorization: 'Bearer ' + jwt, 'Content-Type': 'application/json' };
  if (prefer) headers.Prefer = prefer;
  const response = await fetch(root + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const raw = await response.text();
  let data;
  try { data = JSON.parse(raw); } catch { data = raw; }
  return { status: response.status, data };
}
function expect(response, code) {
  if (response.status !== code) {
    const reason = response.data?.error || response.data?.message || 'unexpected response';
    throw new Error(`Expected HTTP ${code}, received ${response.status} (${typeof reason === 'string' ? reason : 'error object'})`);
  }
  return response.data;
}
async function user(label) {
  const email = `fc12-${label}-${run}@example.test`;
  const password = randomUUID() + 'aB1!';
  expect(await request('/auth/v1/admin/users', {
    method: 'POST', key: service, jwt: service,
    body: { email, password, email_confirm: true, user_metadata: { full_name: 'FC12 ' + label } },
  }), 200);
  return expect(await request('/auth/v1/token?grant_type=password', {
    method: 'POST', body: { email, password },
  }), 200);
}
const api = (endpoint, actor, action, values = {}) => request('/functions/v1/' + endpoint, {
  method: 'POST', jwt: actor?.access_token, body: { action, ...values },
});
const table = (name, actor, query = '', options = {}) => request('/rest/v1/' + name + '?' + query, {
  jwt: actor?.access_token, ...options,
});
const ownerSave = (actor, expected, next, owner = actor.user.id) => request('/rest/v1/rpc/spenddesk_compare_save_v203', {
  method: 'POST', jwt: actor.access_token, body: { p_user_id: owner, p_expected: expected, p_next: next },
});
const wid = (actor) => 'user_id=eq.' + actor.user.id;
const getWorkspace = async (actor) => expect(await table('user_workspaces', actor, wid(actor)), 200)[0].workspace;
const prefix = 'family-access';
const recovered = prefix;
const all = { read: true, create: true, edit: true, delete: true, dashboard: true, notifications: true, combined_reporting: true };
const [owner, member, outsider, secondary] = await Promise.all(['owner', 'member', 'outsider', 'secondary'].map(user));
const ownerId = owner.user.id;
const transaction = (id, amount, type, notes = id) => ({
  id, amount, type, notes, paymentMethod: type === 'card_expense' ? 'Card' : 'Cash',
  date, time: '08:00', category: 'Food', createdAt: Date.now(),
});
const cashIn = transaction('owner-in', 1000, 'cash_added');
const ownerItems = [cashIn, transaction('owner-cash', 100, 'cash_expense', 'FC12 owner cash'), transaction('owner-card', 30, 'card_expense')];
const memberItems = [transaction('member-cash', 11, 'cash_expense', 'FC12 member cash')];
const outsiderItems = [transaction('outside-cash', 900, 'cash_expense', 'FC12 outside cash')];
for (const [actor, transactions] of [[owner, ownerItems], [member, memberItems], [outsider, outsiderItems], [secondary, []]]) {
  const workspace = {
    version: 1, owner: actor.user.email, updatedAt: 100, currency: 'LKR', dateFormat: 'DD/MM/YYYY',
    transactions, categories: [], lendItems: [], profile: { name: actor.user.user_metadata.full_name, privateMarker: 'private-profile-marker' },
    budgetConfig: { lowCashThreshold: 25 }, integrations: { privateMarker: 'private-integration-marker' },
  };
  assert.equal(expect(await ownerSave(actor, null, workspace), 200), 'saved');
}
const memberBefore = await getWorkspace(member);
const outsiderBefore = await getWorkspace(outsider);

await spec('Phase 1: anonymous denied, authenticated listing works', async () => {
  expect(await api(prefix, null, 'list'), 401);
  assert.deepEqual(expect(await api(prefix, member, 'list'), 200).connections, []);
});
await spec('Phase 1: invitation, wrong recipient and concurrent redemption', async () => {
  const { invite_token } = expect(await api(prefix, owner, 'create_invitation', { email: secondary.user.email }), 200);
  expect(await api(prefix, outsider, 'accept_invitation', { invite_token }), 403);
  const replies = await Promise.all(Array.from({ length: 4 }, () => api(prefix, secondary, 'accept_invitation', { invite_token })));
  assert.equal(replies.filter(r => r.status === 200).length, 1);
  assert(replies.every(r => [200, 400, 409].includes(r.status)));
  return replies.map(r => r.status);
});
let connectionId;
await spec('Phase 1: request, duplicate rejection, owner-only decision, decline', async () => {
  const body = { owner_email: owner.user.email, permissions: all };
  const { request: row } = expect(await api(prefix, member, 'create_request', body), 200);
  expect(await api(prefix, member, 'create_request', body), 409);
  const decision = { request_id: row.id, decision: 'approve' };
  expect(await api(prefix, outsider, 'decide_request', decision), 403);
  expect(await api(prefix, member, 'decide_request', decision), 403);
  assert.equal(expect(await api(prefix, outsider, 'list_requests'), 200).requests.length, 0);
  assert.equal(expect(await api(prefix, owner, 'list_requests'), 200).requests[0].id, row.id);
  const approval = await Promise.all([api(prefix, owner, 'decide_request', decision), api(prefix, owner, 'decide_request', decision)]);
  assert.deepEqual(approval.map(r => r.status).sort(), [200, 409]);
  connectionId = approval.find(r => r.status === 200).data.connection.id;
  const { request: declined } = expect(await api(prefix, outsider, 'create_request', body), 200);
  const declinedResult = expect(await api(prefix, owner, 'decide_request', { request_id: declined.id, decision: 'decline' }), 200);
  assert.equal(declinedResult.request.status, 'declined');
});
await spec('Phase 2: own vs delegated projection, outsider denied, private metadata omitted', async () => {
  const own = expect(await api(prefix, member, 'projection', { owner_id: member.user.id }), 200);
  const shared = expect(await api(prefix, member, 'projection', { owner_id: ownerId }), 200);
  assert.equal(own.workspace.transactions[0].id, 'member-cash');
  assert.equal(shared.owner_id, ownerId);
  assert.deepEqual(shared.workspace.transactions.map(t => t.id), ownerItems.map(t => t.id));
  assert(!JSON.stringify(shared).includes('private-'));
  expect(await api(prefix, outsider, 'projection', { owner_id: ownerId }), 403);
});
await spec('RLS: authenticated owner access, foreign workspace read/update denied even with a connection', async () => {
  assert.equal((await getWorkspace(member)).transactions[0].id, 'member-cash');
  assert.deepEqual(expect(await table('user_workspaces', member, wid(owner)), 200), []);
  expect(await table('user_workspaces', member, wid(owner), {
    method: 'PATCH', prefer: 'return=representation', body: { workspace: {} },
  }), 403);
  expect(await table('user_workspaces', owner, wid(owner), { method: 'PATCH', body: { workspace: {} } }), 403);
  assert.deepEqual((await getWorkspace(owner)).transactions, ownerItems);
});
await spec('RLS: participant-scoped connections and audit reads, server-only writes', async () => {
  assert.equal(expect(await table('family_connections', member, 'id=eq.' + connectionId), 200).length, 1);
  assert.deepEqual(expect(await table('family_connections', outsider, 'id=eq.' + connectionId), 200), []);
  const visibleAudit = expect(await table('family_audit_events', outsider, 'owner_id=eq.' + ownerId), 200);
  assert(visibleAudit.every(event => event.actor_id === outsider.user.id));
  assert.equal(visibleAudit.length, 1);
  const direct = await table('family_connections', member, 'id=eq.' + connectionId, {
    method: 'PATCH', prefer: 'return=representation', body: { status: 'revoked' },
  });
  assert(direct.status === 403 || (direct.status === 200 && direct.data.length === 0));
  assert.equal(expect(await api(prefix, member, 'list'), 200).connections.find(c => c.id === connectionId)?.status, 'active');
});
const delegated = (actor, options) => api(recovered, actor, 'delegated_transaction', { owner_id: ownerId, ...options });
const projection = async () => expect(await api(recovered, member, 'projection', { owner_id: ownerId }), 200);
const input = (operation, revision, fields = {}) => ({
  operation, expected_updated_at: revision, request_id: randomUUID(), ...fields,
});
let revoked;
await spec('Phase 3: permission denial, create, retry, stale write, edit and delete', async () => {
  const create = input('create', 100, { transaction: transaction('draft', 25, 'cash_expense') });
  expect(await delegated(secondary, create), 403);
  expect(await delegated(outsider, create), 403);
  const first = expect(await delegated(member, create), 200);
  const retry = expect(await delegated(member, create), 200);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.transaction_id, first.transaction_id);
  assert.equal(retry.workspace.transactions.filter(t => t.id === first.transaction_id).length, 1);
  assert.equal(first.workspace.transactions[0].fc12ActorId, member.user.id);
  assert.equal(first.workspace.transactions[0].fc12OwnerId, ownerId);
  expect(await delegated(member, { ...create, request_id: randomUUID() }), 409);
  const edited = expect(await delegated(member, input('edit', first.workspace.updatedAt, {
    transaction_id: first.transaction_id, transaction: transaction('draft', 42, 'cash_expense'),
  })), 200);
  assert.equal(edited.workspace.transactions.find(t => t.id === first.transaction_id).amount, 42);
  const deleted = expect(await delegated(member, input('delete', edited.workspace.updatedAt, { transaction_id: first.transaction_id })), 200);
  assert.deepEqual(deleted.workspace.transactions, ownerItems);
  const audit = expect(await table('family_audit_events', owner, 'action=eq.delegated_transaction'), 200);
  assert.equal(audit.length, 3);
  assert(audit.every(row => row.actor_id === member.user.id && row.owner_id === ownerId));
});
await spec('Phase 4: consent gating, spending totals, notifications and audit', async () => {
  const overview = expect(await api(recovered, member, 'overview'), 200);
  assert.deepEqual(overview.coverage, { included: 1, available: 1 });
  assert.equal(overview.members[0].today_spending, 130);
  assert.equal(overview.members[0].month_spending, 130);
  assert.equal(overview.members[0].alert.kind, 'spending');
  assert.deepEqual(expect(await api(recovered, secondary, 'overview'), 200).coverage, { included: 0, available: 1 });
  assert.equal(expect(await api(recovered, outsider, 'overview'), 200).members.length, 0);
  const { invite_token } = expect(await api(prefix, owner, 'create_invitation', {
    email: secondary.user.email, permissions: { read: true, combined_reporting: true, notifications: false },
  }), 200);
  expect(await api(prefix, secondary, 'accept_invitation', { invite_token }), 200);
  const hidden = expect(await api(recovered, secondary, 'overview'), 200);
  assert.equal(hidden.members.length, 1);
  assert.equal(hidden.members[0].alert, null);
  assert.equal(expect(await table('family_audit_events', owner, 'action=eq.family_overview_read'), 200).length, 2);
});
await spec('Phase 5: all three query contracts, dashboard permission, audit and write denial', async () => {
  const query = (actor, name, options) => api(recovered, actor, 'assistant_query', { owner_id: ownerId, query: name, ...options });
  const spending = expect(await query(member, 'spending', { period: 'today' }), 200);
  assert.equal(spending.result.total, 130);
  assert.equal(spending.target.owner_id, ownerId);
  assert.equal(spending.target.actor_id, member.user.id);
  const month = expect(await query(member, 'spending', { period: 'month' }), 200);
  assert.equal(month.result.total, 130);
  const last = expect(await query(member, 'last_activity'), 200);
  const recent = expect(await query(member, 'transactions'), 200);
  assert(last.result.activity.id);
  assert.equal(JSON.stringify(recent).includes('notes'), false);
  assert.equal(JSON.stringify(recent).includes('owner-card'), true);
  expect(await query(secondary, 'spending'), 403);
  expect(await query(outsider, 'spending'), 403);
  expect(await query(member, 'create_transaction'), 400);
  assert.equal(expect(await table('family_audit_events', owner, 'action=eq.assistant_query'), 200).length, 4);
});
await spec('Owner CAS checks RLS, authenticated identity, revisions and concurrent saves', async () => {
  const base = await getWorkspace(outsider);
  const first = { ...base, updatedAt: base.updatedAt + 1 };
  const second = { ...first, currency: 'USD' };
  expect(await ownerSave(member, base, first, outsider.user.id), 403);
  assert.equal(expect(await ownerSave(outsider, base, { ...base, currency: 'EUR' }), 200), 'conflict');
  const responses = await Promise.all([ownerSave(outsider, base, first), ownerSave(outsider, base, second)]);
  const status = responses.map(r => expect(r, 200));
  assert.deepEqual(status.toSorted(), ['conflict', 'saved']);
  const committed = status[0] === 'saved' ? first : second;
  assert.equal(expect(await ownerSave(outsider, base, committed), 200), 'already_saved');
  assert.deepEqual(await getWorkspace(outsider), committed);
  assert.equal(expect(await ownerSave(outsider, committed, { ...base, updatedAt: committed.updatedAt + 1 }), 200), 'saved');
});
await spec('Validated owner enrollment keeps the privileged save path exclusive', async () => {
  const base = await getWorkspace(outsider);
  const next = { ...base, updatedAt: base.updatedAt + 1 };
  const body = { p_user_id: outsider.user.id, p_email: outsider.user.email, p_expected: base, p_next: next };
  const roster = '/rest/v1/spenddesk_validated_accounts?user_id=eq.' + outsider.user.id;
  expect(await request(roster, { method:'POST', key: service, jwt: service, body: {user_id: outsider.user.id} }), 201);
  try {
    expect(await ownerSave(outsider, base, next), 403);
    const path = '/rest/v1/rpc/spenddesk_compare_save_validated';
    expect(await request(path, { method:'POST', jwt: outsider.access_token, body }), 403);
    const call = value => request(path, { method:'POST', key: service, jwt: service, body: value });
    expect(await call({ ...body, p_email: member.user.email }), 403);
    assert.equal(expect(await call(body), 200), 'saved');
    assert.equal(expect(await call({ ...body, p_expected: next, p_next: {...next, currency:'USD'} }), 200), 'conflict');
  } finally {
    expect(await request(roster, { method:'DELETE', key: service, jwt: service }), 204);
  }
});
await spec('Owner and delegate racing from one snapshot have one winner', async () => {
  const base = await getWorkspace(owner);
  const next = { ...base, updatedAt: base.updatedAt + 1, transactions: [transaction('owner-race', 12, 'cash_expense'), ...base.transactions] };
  const values = input('create', base.updatedAt, { transaction: transaction('delegate-race', 15, 'cash_expense') });
  const [ownerResponse, delegateResponse] = await Promise.all([ownerSave(owner, base, next), delegated(member, values)]);
  const ownerResult = expect(ownerResponse, 200);
  assert(ownerResult === 'saved' && delegateResponse.status === 409 || ownerResult === 'conflict' && delegateResponse.status === 200);
  const after = await getWorkspace(owner);
  assert.equal(after.transactions.filter(row => ['owner-race', 'delegate-race'].includes(row.notes)).length, 1);
  assert.equal(expect(await ownerSave(owner, after, { ...base, updatedAt: after.updatedAt + 1 }), 200), 'saved');
});
await spec('Direct authenticated calls to service-only financial RPCs are denied', async () => {
  for (const [rpc, body] of [
    ['fc12_apply_delegated_transaction', {p_actor: ownerId, p_owner: member.user.id, p_operation: 'create', p_revision: 100, p_request: run, p_transaction_id: null, p_transaction: ownerItems[1]}],
    ['fc12_revoke_connection', {p_actor: ownerId, p_connection: connectionId}],
  ]) expect(await request('/rest/v1/rpc/' + rpc, {method:'POST', jwt: member.access_token, body}), 403);
});
await spec('Phase 3: financial amount, date and transaction type validation', async () => {
  const revision = (await projection()).workspace.updatedAt;
  const results = [];
  for (const tx of [transaction('invalid-zero', 0, 'cash_expense'),
    { ...transaction('invalid-date', 10, 'cash_expense'), date: 'not-a-date' },
    transaction('invalid-type', 10, 'not-a-transaction-type')]) {
    const currentRevision = (await projection()).workspace.updatedAt;
    const reply = await delegated(member, input('create', currentRevision, { transaction: tx }));
    results.push({ fixture: tx.id, status: reply.status });
  }
  const current = await getWorkspace(owner);
  const changed = current.updatedAt !== revision;
  assert(!changed && results.every(result => result.status === 400), JSON.stringify({ results, workspaceChanged: changed }));
});
await spec('A failed audit insert rolls back the financial write and workspace revision', async () => {
  const postgres = 'postgresql://postgres:postgres@127.0.0.1:55122/postgres';
  const psql = (command) => execFileSync('psql', ['-XAtq', '-v', 'ON_ERROR_STOP=1', postgres, '-c', command]);
  const base = await getWorkspace(owner);
  const mutation = input('create', base.updatedAt, { transaction: transaction('audit-fault', 17, 'cash_expense') });
  assert.match(mutation.request_id, /^[0-9a-f-]{36}$/);
  psql(`create function private.fc12_test_fail_audit() returns trigger language plpgsql as $test$
    begin if new.request_id = '${mutation.request_id}' then raise exception 'synthetic audit failure'; end if;
    return new; end; $test$;
    create trigger fc12_test_fail_audit before insert on public.family_audit_events
      for each row execute function private.fc12_test_fail_audit();`);
  try {
    expect(await delegated(member, mutation), 503);
    assert.deepEqual(await getWorkspace(owner), base);
  } finally {
    psql('drop trigger fc12_test_fail_audit on public.family_audit_events; drop function private.fc12_test_fail_audit()');
  }
});
await spec('Phase 3: simultaneous same-revision writes have one winner and one persisted audit', async () => {
  const revision = (await projection()).workspace.updatedAt;
  const ids = Array.from({ length: 8 }, () => input('create', revision, { transaction: transaction('race', 7, 'cash_expense') }));
  const replies = await Promise.all(ids.map(values => delegated(member, values)));
  const statuses = replies.map(response => response.status);
  const current = await getWorkspace(owner);
  const persisted = current.transactions.filter(record => record.notes === 'race').length;
  const audit = expect(await table('family_audit_events', owner, 'action=eq.delegated_transaction'), 200);
  const attempts = audit.filter(row => ids.some(values => values.request_id === row.metadata?.request_id)).length;
  const actual = { statuses, persisted, auditEvents: attempts };
  assert(statuses.filter(code => code === 200).length === 1 && statuses.filter(code => code === 409).length === 7 && persisted === 1 && attempts === 1, JSON.stringify(actual));
  return actual;
});
await spec('Phase 3: concurrent identical retries have one transaction and one audit', async () => {
  const revision = (await projection()).workspace.updatedAt;
  const values = input('create', revision, { transaction: transaction('retry-race', 9, 'cash_expense') });
  const replies = await Promise.all(Array.from({ length: 8 }, () => delegated(member, values)));
  const ids = [...new Set(replies.filter(r => r.status === 200).map(r => r.data.transaction_id))];
  const persisted = (await getWorkspace(owner)).transactions.filter(record => record.notes === 'retry-race').length;
  const audit = expect(await table('family_audit_events', owner, 'action=eq.delegated_transaction'), 200);
  const attempts = audit.filter(row => row.metadata?.request_id === values.request_id).length;
  const actual = { statuses: replies.map(r => r.status), returnedTransactionIds: ids.length, persisted, auditEvents: attempts };
  assert(ids.length === 1 && persisted === 1 && attempts === 1 && replies.every(r => r.status === 200), JSON.stringify(actual));
  assert.equal(replies.filter(response => !response.data.duplicate).length, 1);
  expect(await delegated(member, { ...values, transaction: transaction('different-payload', 13, 'cash_expense') }), 409);
  return actual;
});
await spec('Phase 3: an in-flight delegated save is denied when revocation commits first', async () => {
  const postgres = 'postgresql://postgres:postgres@127.0.0.1:55122/postgres';
  assert.match(ownerId, /^[0-9a-f-]{36}$/);
  const { invite_token } = expect(await api(prefix, owner, 'create_invitation', {
    email: secondary.user.email, permissions: all,
  }), 200);
  const authorized = expect(await api(prefix, secondary, 'accept_invitation', { invite_token }), 200).connection;
  const revision = (await getWorkspace(owner)).updatedAt;
  const values = input('create', revision, { transaction: transaction('revocation-race', 4, 'cash_expense') });
  const lock = spawn('psql', ['-XAtq', '-v', 'ON_ERROR_STOP=1', postgres], { stdio: ['pipe', 'pipe', 'inherit'] });
  let output = '';
  lock.stdout.on('data', chunk => { output += chunk; });
  const waitFor = async (predicate) => {
    for (let i = 0; i < 60; i++) {
      if (predicate()) return;
      await delay(50);
    }
    throw new Error('Timed out waiting for the local lock checkpoint');
  };
  let save;
  try {
    lock.stdin.write("BEGIN; SELECT user_id FROM public.user_workspaces WHERE user_id = '" + ownerId + "' FOR UPDATE;\n");
    await waitFor(() => output.includes(ownerId));
    save = delegated(secondary, values);
    await waitFor(() => Number(execFileSync('psql', ['-XAtq', postgres, '-c',
      "select count(*) from pg_stat_activity where wait_event_type = 'Lock' and lower(query) like '%fc12_apply_delegated_transaction%'"],
    { encoding: 'utf8', timeout: 3000 })) > 0);
    expect(await api(prefix, owner, 'revoke', { connection_id: authorized.id }), 200);
  } finally {
    lock.stdin.end('ROLLBACK;\n');
  }
  const reply = await save;
  const persisted = (await getWorkspace(owner)).transactions.some(record => record.notes === 'revocation-race');
  const actual = { status: reply.status, persisted };
  assert(reply.status === 403 && !persisted, JSON.stringify(actual));
  return actual;
});
await spec('Revocation: only owner can revoke; same session loses projection, writes, overview and assistant', async () => {
  expect(await api(prefix, member, 'revoke', { connection_id: connectionId }), 403);
  expect(await api(prefix, owner, 'revoke', { connection_id: connectionId }), 200);
  revoked = true;
  expect(await api(prefix, member, 'projection', { owner_id: ownerId }), 403);
  expect(await delegated(member, input('create', 100, { transaction: transaction('revoked', 40, 'cash_expense') })), 403);
  assert.equal(expect(await api(recovered, member, 'overview'), 200).members.length, 0);
  expect(await api(recovered, member, 'assistant_query', { owner_id: ownerId, query: 'spending' }), 403);
  assert.equal(expect(await api(prefix, member, 'list'), 200).connections.find(row => row.id === connectionId).status, 'revoked');
});
await spec('Financial isolation: delegated mutations preserve actor and outsider workspaces and unrelated owner entries', async () => {
  assert.deepEqual(await getWorkspace(member), memberBefore);
  const outsiderAfter = await getWorkspace(outsider);
  assert.deepEqual({ ...outsiderAfter, updatedAt: outsiderBefore.updatedAt }, outsiderBefore);
  const current = await getWorkspace(owner);
  assert.deepEqual(current.transactions.filter(t => ownerItems.some(saved => saved.id === t.id)), ownerItems);
});
await spec('Financial consistency: normal cloud clients can still accept the workspace ownership marker', async () => {
  const current = await getWorkspace(owner);
  assert.equal(current.owner === owner.user.email, true, 'Delegated writes replace the email ownership marker with a user UUID; App.applyCloudWorkspace rejects it as a different owner.');
});
if (process.env.UI_FIXTURE_PATH && revoked) {
  for (const [actor, transactions] of [[owner, ownerItems], [member, memberItems], [outsider, outsiderItems]]) {
    const workspace = await getWorkspace(actor);
    assert.equal(expect(await ownerSave(actor, workspace, {
      ...workspace, owner: actor.user.email, transactions, updatedAt: Math.max(Date.now(), workspace.updatedAt + 1),
    }), 200), 'saved');
  }
  const signout_member = await user('signout-member');
  const workspace = await getWorkspace(member);
  assert.equal(expect(await ownerSave(signout_member, null, {
    ...workspace, owner: signout_member.user.email, profile: { ...workspace.profile, name: 'FC12 signout member' },
  }), 200), 'saved');
  for (const actor of [member, signout_member]) {
    const { invite_token } = expect(await api(prefix, owner, 'create_invitation', {
      email: actor.user.email, permissions: all,
    }), 200);
    expect(await api(prefix, actor, 'accept_invitation', { invite_token }), 200);
  }
  writeFileSync(process.env.UI_FIXTURE_PATH, JSON.stringify({ member, owner, outsider, signout_member, ownerId, connectionId }), { mode: 0o600 });
}
process.exitCode = Number(results.some(row => row.status === 'FAIL'));
