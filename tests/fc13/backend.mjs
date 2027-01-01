// Run against the same dedicated loopback stack as tests/fc12/backend.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const fixtures = JSON.parse(readFileSync(process.env.UI_FIXTURE_PATH, 'utf8'));
const { owner, member, outsider, signout_member: fresh } = fixtures;
const key = process.env.ANON_KEY || process.env.PUBLISHABLE_KEY;
const root = 'http://127.0.0.1:55120';
const view = { read: true, create: false, edit: false, delete: false, manage_connections: false };

async function request(actor, path, body, expected = 200) {
  const response = await fetch(root + path, {
    method: body ? 'POST' : 'GET',
    headers: { apikey: key, Authorization: 'Bearer ' + actor.access_token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const result = await response.json();
  assert.equal(response.status, expected, JSON.stringify(result));
  return result;
}
const family = (actor, action, body = {}, status) => request(actor, '/functions/v1/family-access', { action, ...body }, status);
const logs = actor => request(actor, '/rest/v1/notification_logs?select=title,body,url,read_at&order=created_at.desc');
const directory = actor => family(actor, 'directory');
const send = (actor, email, direction, permissions = view, status) => family(actor, 'send_request', { email, direction, permissions }, status);
const respond = (actor, request_id, decision, permissions, status) =>
  family(actor, 'respond_request', { request_id, decision, permissions }, status);

assert.deepEqual((await directory(outsider)).connections, []);
await send(outsider, outsider.user.email, 'access', view, 400);
await send(outsider, 'unregistered@example.test', 'access');
assert.deepEqual(await logs(outsider), []);
const unavailable = (await directory(outsider)).sent.find(row => row.target_email === 'unregistered@example.test');
assert(unavailable && unavailable.status === 'pending');
assert.deepEqual(Object.keys(unavailable).sort(), ['created_at', 'direction', 'id', 'status', 'target_email']);
await send(outsider, 'unregistered@example.test', 'access', view, 409);
await respond(outsider, unavailable.id, 'cancel');
await send(outsider, member.user.email, 'access');
await send(outsider, member.user.email, 'access', view, 409);
const pending = (await directory(outsider)).sent.find(row => row.target_email === member.user.email);
assert.deepEqual(Object.keys(pending).sort(), Object.keys(unavailable).sort());
assert(!(await directory(outsider)).requests.some(row => row.id === pending.id));
const access = (await directory(member)).requests.find(row => row.requester_id === outsider.user.id && row.direction === 'access');
assert(access);
assert.equal((await logs(member))[0].url, '?route=family-connect&request=' + access.id);
assert.match((await logs(member))[0].body, /requested access to your account/);
assert(!(await directory(owner)).requests.some(row => row.id === access.id));
await respond(owner, access.id, 'approve', view, 403);
await respond(outsider, access.id, 'approve', view, 403);
await family(member, 'decide_request', { request_id: access.id, decision: 'approve' }, 403);
await respond(member, access.id, 'approve', { ...view, create: true, edit: true });
await respond(member, access.id, 'approve', view, 409);
assert.match((await logs(outsider))[0].title, /accepted/);
const granted = (await directory(outsider)).connections.find(row => row.owner_id === member.user.id);
assert(granted.permissions.create && granted.permissions.edit && !granted.permissions.delete);
await family(member, 'projection', { owner_id: outsider.user.id }, 403);
await family(outsider, 'update_permissions', { connection_id: granted.id, permissions: { ...view, delete: true } }, 403);
await family(member, 'update_permissions', { connection_id: granted.id, permissions: view });
assert(!(await family(outsider, 'projection', { owner_id: member.user.id })).permissions.create);
await family(member, 'revoke', { connection_id: granted.id });
await family(outsider, 'projection', { owner_id: member.user.id }, 403);
console.log('PASS access request, notification isolation, approval, preset, permission updates, and revocation');

await send(outsider, fresh.user.email, 'share', { ...view, delete: true });
const share = (await directory(fresh)).requests.find(row => row.owner_id === outsider.user.id && row.direction === 'share');
assert(share);
assert.match((await logs(fresh))[0].body, /invited you to access their account/);
await respond(outsider, share.id, 'approve', view, 403);
await respond(fresh, share.id, 'approve', { ...view, create: true, edit: true });
const shared = (await directory(fresh)).connections.find(row => row.owner_id === outsider.user.id);
assert(shared.permissions.delete && !shared.permissions.create && !shared.permissions.edit);
await family(outsider, 'projection', { owner_id: fresh.user.id }, 403);
await family(outsider, 'revoke', { connection_id: shared.id });
await send(fresh, outsider.user.email, 'access');
const declined = (await directory(outsider)).requests.find(row => row.requester_id === fresh.user.id && row.status === 'pending');
await respond(outsider, declined.id, 'decline');
assert.match((await logs(fresh))[0].title, /declined/);
await send(fresh, outsider.user.email, 'access');
const cancelled = (await directory(outsider)).requests.find(row => row.requester_id === fresh.user.id && row.status === 'pending');
await respond(fresh, cancelled.id, 'cancel');
await respond(outsider, cancelled.id, 'approve', view, 409);
console.log('PASS share direction, no reciprocal grant, decline notification, and cancellation');
