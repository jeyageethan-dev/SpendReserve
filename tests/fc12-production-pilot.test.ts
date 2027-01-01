import assert from 'node:assert/strict';
import test from 'node:test';
import { familyPilotIds } from '../supabase/functions/family-access/pilot';

const production = 'https://nlomzcogrzaejbwnhmjx.supabase.co';
const owner = 'a1000000-0000-4000-8000-000000000001';
const member = 'a1000000-0000-4000-8000-000000000002';
const outsider = 'a1000000-0000-4000-8000-000000000003';

test('the production pilot fails closed unless it contains exactly two distinct account IDs', () => {
  for (const invalid of [undefined, '', owner, `${owner},${owner}`, `${owner},*`, `${owner},${member},${outsider}`]) {
    assert.equal(familyPilotIds(production, invalid)?.size, 0);
  }
  const pilot = familyPilotIds(production, `${owner}, ${member.toUpperCase()}`);
  assert.deepEqual([...pilot!], [owner, member]);
  assert.equal(pilot?.has(outsider), false);
});

test('an isolated backend retains its existing behavior without a production pilot list', () => {
  assert.equal(familyPilotIds('http://127.0.0.1:55121'), null);
  assert.equal(familyPilotIds('http://127.0.0.1:55121', `${owner},${member}`)?.size, 2);
});
