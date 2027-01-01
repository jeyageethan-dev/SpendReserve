import assert from 'node:assert/strict';
import test from 'node:test';
import { productionSupabaseUrl } from '../src/html-runtime/production-workspace';
import { isFc12StagingLocation, readFc12StagingConfig } from '../src/html-runtime/fc12-staging';

const options = {
  VITE_FC12_STAGING_ORIGIN: 'https://spendreserve-review.vercel.app',
  VITE_SUPABASE_URL: 'https://abcdefghijklmnopqrst.supabase.co',
  VITE_SUPABASE_ANON_KEY: 'sb_publishable_fixture',
  VITE_FAMILY_ACCESS_ENABLED: 'true',
};

test('hosted FC12 requires an isolated Supabase project and public credentials', () => {
  const config = readFc12StagingConfig(options);
  assert.equal(config.url, options.VITE_SUPABASE_URL);
  for (const unsafe of [
    { VITE_SUPABASE_URL: productionSupabaseUrl },
    { VITE_SUPABASE_URL: 'http://127.0.0.1:55121' },
    { VITE_SUPABASE_ANON_KEY: 'sb_secret_fixture' },
    { VITE_FC12_STAGING_ORIGIN: 'https://jeyageethan-dev.github.io' },
    { VITE_FAMILY_ACCESS_ENABLED: 'false' },
    { VITE_LOCAL_ISOLATION: 'true' },
  ]) {
    assert.throws(() => readFc12StagingConfig({ ...options, ...unsafe }));
  }
});

test('hosted FC12 mounts only at its configured origin and root path', () => {
  const { origin } = readFc12StagingConfig(options);
  assert.equal(isFc12StagingLocation(new URL('/?google_sheets=connected', origin), origin), true);
  assert.equal(isFc12StagingLocation(new URL('/SpendReserve/app/dashboard/', origin), origin), true);
  assert.equal(isFc12StagingLocation(new URL('/SpendReserve/login/', origin), origin), true);
  for (const target of ['https://another.vercel.app/', origin + '/other/', origin + '.example.test/']) {
    assert.equal(isFc12StagingLocation(new URL(target), origin), false);
  }
});
