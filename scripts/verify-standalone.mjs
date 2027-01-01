import { spawnSync } from 'node:child_process';

const verifiers = [
  'verify-auth-stage.cjs',
  'verify-local-undo.cjs',
  'verify-release-gates.cjs',
  'verify-salary-management.cjs',
  'verify-stage-auto-sync.cjs',
  'verify-stage-backup-alerts.cjs',
  'verify-stage-ledger.cjs',
  'verify-stage-offline.cjs',
  'verify-stage-persistence.cjs',
  'verify-stage-sheets.cjs',
  'verify-core-engine.mjs',
  'verify-html-runtime.ts',
];

for (const verifier of verifiers) {
  const args = verifier.endsWith('.ts') ? ['--import', 'tsx'] : [];
  const result = spawnSync(process.execPath, [...args, 'scripts/' + verifier], { stdio: 'inherit' });
  console.log((result.status === 0 ? 'PASS ' : 'FAIL ') + verifier);
  if (result.status !== 0) process.exitCode = 1;
}
