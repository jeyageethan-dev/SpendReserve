# FC12 local regression suite

Use a dedicated local Supabase CLI project with Auth, PostgREST and PostgreSQL. Initialize it in a disposable directory and copy the repository migrations. Exclude only the payment-reminder cron migration, 20261230121000_payment_reminders.sql, because it names the production reminder function. Use ports 55121 for the API and 55122 for PostgreSQL. These tests use local password authentication and synthetic users; keep email confirmation disabled in this isolated project. Never link this project to a hosted database.

From the repository root, after starting that project, export its local ANON_KEY and SERVICE_ROLE_KEY from the CLI status output. Keep those environment values out of files tracked by Git. Run the following listeners in two terminals.

```sh
SUPABASE_URL=http://127.0.0.1:55121 SUPABASE_SERVICE_ROLE_KEY="$SERVICE_ROLE_KEY" \
  FC12_FAMILY_ACCESS_ENABLED=true deno run --allow-read --allow-env \
  --allow-net=127.0.0.1 tests/fc12/serve.ts ../../supabase/functions/family-access/index.ts 55125
```

Cache the Deno source dependencies first with `deno cache supabase/functions/family-access/index.ts`.

```sh
node tests/fc12/gateway.mjs
```

Run `node tests/fc12/backend.mjs`. The suite requires `psql` and uses two local database checkpoints for the audit rollback and the revocation race. To run the browser suite, export UI_FIXTURE_PATH to a private temporary directory before running the backend suite, so it retains the synthetic sessions and prepares the browser records.

```sh
VITE_FAMILY_ACCESS_ENABLED=true VITE_LOCAL_ISOLATION=true \
  VITE_SUPABASE_URL=http://127.0.0.1:55120 VITE_SUPABASE_ANON_KEY="$ANON_KEY" \
  npm exec --offline -- vite build --mode fc12-isolated --outDir /tmp/fc12-rehearsal
npm exec --offline -- vite build --mode production-rollout --outDir /tmp/fc12-rollout
```

Serve the rehearsal directory on 127.0.0.1:55130 and the production-rollout directory on 127.0.0.1:55131. Install Python Playwright and its Chromium, then run `python tests/fc12/browser.py` with UI_FIXTURE_PATH and ANON_KEY exported. FC12_CHROMIUM_EXECUTABLE optionally selects an installed Chromium. Repeat the backend suite before rerunning the browser suite because the latter revokes the synthetic connection. Remove the fixture with session credentials when finished.
