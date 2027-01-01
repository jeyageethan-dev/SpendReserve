import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const migrations = 'supabase/migrations/';
const staged = read(migrations + '20270101122000_fc12_atomic_workspace_writes.sql');
function section(start, end) {
  const a = staged.indexOf(start);
  const b = end ? staged.indexOf(end, a) : staged.length;
  if (a < 0 || b <= a) throw new Error('Review the FC12 production SQL boundaries.');
  return staged.slice(a, b);
}
const ownerCas = section('create function private.fc12_compare_save(', 'create or replace function public.spenddesk_compare_save_validated(');
const delegated = section('create unique index fc12_delegated_request_once');
const anchor = '  v_permission := case p_operation';
if (delegated.split(anchor).length !== 2) throw new Error('Review where the pilot membership locks are acquired.');
const pilotDelegation = delegated.replace(anchor, `  -- Lock both enrollments before the ledger and connection locks. A pilot
  -- removal cannot take effect before an in-flight delegated write finishes.
  perform user_id from private.fc12_production_pilot
    where user_id in (p_actor, p_owner) order by user_id for key share;
  if not found or (select count(*) from private.fc12_production_pilot
      where user_id in (p_actor, p_owner)) <> 2 then
    return jsonb_build_object('code','FORBIDDEN');
  end if;
  v_permission := case p_operation`);

process.stdout.write([
  'begin;\nset local lock_timeout = \'5s\';\nset local statement_timeout = \'30s\';',
  ...['20270101110000_fc12_family_access_foundation.sql', '20270101113000_fc12_harden_server_writes.sql',
    '20270101121000_fc12_connection_requests.sql'].map(name => read(migrations + name)),
  read('docs/release-candidates/fc12-production-pilot.sql'),
  ownerCas,
  pilotDelegation,
  'commit;',
].join('\n'));
