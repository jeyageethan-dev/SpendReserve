import json
import os
from pathlib import Path
from urllib.request import Request, urlopen
from playwright.sync_api import expect, sync_playwright

root = 'http://127.0.0.1:55130'
baseline = 'http://127.0.0.1:55131'
backend = 'http://127.0.0.1:55120'
fixtures = json.loads(Path(os.environ['UI_FIXTURE_PATH']).read_text())
allowed = tuple(origin + '/' for origin in (root, baseline, backend))
results = []

def spec(name, run):
    try:
        detail = run()
        row = dict(name=name, status='PASS', detail=detail)
    except Exception as error:
        row = dict(name=name, status='FAIL', detail=str(error))
    results.append(row)
    print(json.dumps(row), flush=True)

def open_page(browser, actor=None):
    context = browser.new_context(viewport={'width': 1380, 'height': 1000}, service_workers='block')
    context.route('**/*', lambda r: r.continue_() if r.request.url.startswith(allowed) else r.abort())
    if actor:
        context.add_init_script(f'localStorage.setItem("sb-127-auth-token", {json.dumps(json.dumps(fixtures[actor]))});')
    page = context.new_page()
    page.set_default_timeout(7000)
    return context, page

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path=os.environ.get('FC12_CHROMIUM_EXECUTABLE'))
    def production_guard():
        context, page = open_page(browser)
        try:
            page.goto(baseline + '/', wait_until='networkidle')
            expect(page.get_by_text('This build is configured for the SpendReserve production site.', exact=True)).to_be_visible()
            return 'The production-rollout root rejects the rehearsal origin.'
        finally:
            context.close()

    def wrong_rehearsal_origin():
        context, page = open_page(browser)
        try:
            context.route('http://localhost:55130/**', lambda route: route.continue_())
            page.goto('http://localhost:55130/', wait_until='networkidle')
            expect(page.get_by_text('This FC12 rehearsal is restricted to its local test origin.', exact=True)).to_be_visible()
        finally:
            context.close()

    def signed_out():
        context, page = open_page(browser)
        navigations = []
        page.on('framenavigated', lambda frame: navigations.append(frame.url) if frame == page.main_frame else None)
        try:
            page.goto(root, wait_until='networkidle')
            expect(page.get_by_role('button', name='Sign In', exact=False).first).to_be_visible()
            page.wait_for_timeout(2200)
            assert navigations == [root + '/'], navigations
            return 'Sign-in stayed visible with one document navigation.'
        finally:
            context.close()

    def switch_and_revoke():
        context, page = open_page(browser, 'member')
        navigations, actor_requests = [], []
        page.on('framenavigated', lambda frame: navigations.append(frame.url) if frame == page.main_frame else None)
        page.on('request', lambda req: actor_requests.append(req.headers.get('authorization')) if req.url == backend + '/functions/v1/family-access' and req.method == 'POST' else None)
        try:
            page.goto(root, wait_until='networkidle')
            close_setup = page.get_by_role('button', name='Close setup')
            if close_setup.is_visible():
                close_setup.click()
            expect(page.get_by_text('FC12 member cash', exact=True)).to_be_visible()
            expect(page.get_by_role('main')).to_have_count(1)
            assert page.locator('#sd5-react .sd5-head').count() == 0
            assert page.get_by_text('FC12 owner cash', exact=True).count() == 0
            page.locator('button[title="Account"]').click()
            page.get_by_role('button', name='Connected account', exact=True).click()
            expect(page.get_by_text('FC12 owner cash', exact=True)).to_be_visible()
            assert page.get_by_text('FC12 member cash', exact=True).count() == 0
            page.locator('button[title="Account"]').click()
            page.get_by_role('button', name='Return to my account').click()
            expect(page.get_by_text('FC12 member cash', exact=True)).to_be_visible()
            page.locator('button[title="Account"]').click()
            page.get_by_role('button', name='Connected account', exact=True).click()
            expect(page.get_by_text('FC12 owner cash', exact=True)).to_be_visible()
            token = fixtures['owner']['access_token']
            urlopen(Request(backend + '/functions/v1/family-access',
                data=json.dumps(dict(action='revoke', connection_id=fixtures['connectionId'])).encode(),
                headers={'Authorization': f'Bearer {token}', 'apikey': os.environ['ANON_KEY'], 'Content-Type': 'application/json'}), timeout=5).close()
            expect(page.get_by_text('FC12 member cash', exact=True)).to_be_visible(timeout=13000)
            assert page.get_by_text('FC12 owner cash', exact=True).count() == 0
            assert navigations == [root + '/'], navigations
            assert actor_requests and all(token == 'Bearer ' + fixtures['member']['access_token'] for token in actor_requests)
            return 'Own and shared ledgers switched with the same authenticated actor; returning and revoking restored the member ledger without a document reload.'
        finally:
            context.close()

    def accounts_isolated():
        context, page = open_page(browser, 'outsider')
        try:
            page.goto(root, wait_until='networkidle')
            close_setup = page.get_by_role('button', name='Close setup')
            if close_setup.is_visible():
                close_setup.click()
            expect(page.get_by_text('FC12 outside cash', exact=True)).to_be_visible()
            assert page.get_by_text('FC12 owner cash', exact=True).count() == 0
            page.locator('button[title="Account"]').click()
            expect(page.get_by_text('No approved connections')).to_be_visible()
        finally:
            context.close()

    def delegated_and_overview():
        context, page = open_page(browser, 'member')
        try:
            page.goto(root, wait_until='networkidle')
            close_setup = page.get_by_role('button', name='Close setup')
            if close_setup.is_visible():
                close_setup.click()
            page.get_by_role('button', name='Settings', exact=True).first.click()
            expect(page.locator('p').filter(has_text='Combined overview')).to_be_visible()
            expect(page.get_by_text('Today LKR 130', exact=False)).to_be_visible()
            expect(page.get_by_text('Important', exact=True)).to_be_visible()
            page.locator('button[title="Account"]').click()
            page.get_by_role('button', name='Connected account', exact=True).click()
            expect(page.get_by_text('FC12 owner cash', exact=True)).to_be_visible()
            page.get_by_role('button', name='Spend', exact=False).last.click()
            page.get_by_placeholder('0.00').fill('23')
            page.get_by_placeholder('e.g. Dinner', exact=False).fill('FC12 browser delegated record')
            page.get_by_role('button', name='Save Transaction', exact=True).click()
            expect(page.get_by_text('Transaction saved.', exact=True)).to_be_visible()
            expect(page.get_by_role('button', name='Save Transaction', exact=True)).to_have_count(0)
            token = fixtures['owner']['access_token']
            response = urlopen(Request(backend + '/rest/v1/user_workspaces?select=workspace',
                headers={'Authorization': f'Bearer {token}', 'apikey': os.environ['ANON_KEY']}), timeout=5)
            ledger = json.load(response)[0]['workspace']
            matches = [tx for tx in ledger['transactions'] if tx['amount'] == 23]
            assert len(matches) == 1
            assert matches[0]['fc12ActorId'] == fixtures['member']['user']['id']
            assert matches[0]['fc12OwnerId'] == fixtures['ownerId']
            assert ledger['owner'] == fixtures['owner']['user']['email']
            owner_context, owner_page = open_page(browser, 'owner')
            try:
                owner_page.goto(root, wait_until='networkidle')
                expect(owner_page.get_by_text('FC12 browser delegated record', exact=True)).to_be_visible()
            finally:
                owner_context.close()
            return 'Overview and alert rendered; the transaction persisted once with both identities and loaded in the owner browser.'
        finally:
            context.close()

    def stale_browser_write():
        context, page = open_page(browser, 'member')
        owner = fixtures['owner']
        headers = {'Authorization': 'Bearer ' + owner['access_token'], 'apikey': os.environ['ANON_KEY']}
        rest = backend + '/rest/v1/'
        try:
            page.goto(root, wait_until='networkidle')
            close_setup = page.get_by_role('button', name='Close setup')
            if close_setup.is_visible():
                close_setup.click()
            page.locator('button[title="Account"]').click()
            page.get_by_role('button', name='Connected account', exact=True).click()
            expect(page.get_by_text('FC12 owner cash', exact=True)).to_be_visible()
            page.get_by_role('button', name='Spend', exact=False).last.click()
            page.get_by_placeholder('0.00').fill('61')
            with urlopen(Request(rest + 'user_workspaces?select=workspace', headers=headers), timeout=5) as result:
                current = json.load(result)[0]['workspace']
            next_workspace = dict(current, updatedAt=current['updatedAt'] + 1)
            payload = dict(p_user_id=fixtures['ownerId'], p_expected=current, p_next=next_workspace)
            with urlopen(Request(rest + 'rpc/spenddesk_compare_save_v203', data=json.dumps(payload).encode(),
                headers={**headers, 'Content-Type':'application/json'}), timeout=5) as result:
                assert json.load(result) == 'saved'
            page.get_by_role('button', name='Save Transaction', exact=True).click()
            expect(page.get_by_text('The account changed while you were editing.', exact=False)).to_be_visible()
            expect(page.get_by_text('Transaction saved.', exact=True)).to_have_count(0)
            with urlopen(Request(rest + 'user_workspaces?select=workspace', headers=headers), timeout=5) as result:
                assert json.load(result)[0]['workspace'] == next_workspace
            return 'An owner save invalidated the open delegated draft. The browser reported the conflict and the server ledger stayed intact.'
        finally:
            context.close()

    def sign_out_from_family():
        context, page = open_page(browser, 'signout_member')
        try:
            page.goto(root, wait_until='networkidle')
            close_setup = page.get_by_role('button', name='Close setup')
            if close_setup.is_visible():
                close_setup.click()
            expect(page.get_by_text('FC12 member cash', exact=True)).to_be_visible()
            page.locator('button[title="Account"]').click()
            page.get_by_role('button', name='Connected account', exact=True).click()
            expect(page.get_by_text('FC12 owner cash', exact=True)).to_be_visible()
            page.locator('button[title="Account"]').click()
            page.get_by_role('button', name='Sign Out', exact=True).click()
            page.get_by_role('dialog').get_by_role('button', name='Sign Out', exact=True).click()
            expect(page.get_by_role('heading', name='Welcome back', exact=True)).to_be_visible()
            summary = page.evaluate('''email => {
                const records = JSON.parse(localStorage.getItem('money_tracker_transactions_v2_' + email) || '[]');
                const replay = JSON.parse(localStorage.getItem('spenddesk_pending_sync_v1_' + email) || '{}');
                return [records.map(row => row.id), Object.keys(replay.transactionUpserts || {})];
            }''', fixtures['signout_member']['user']['email'])
            assert summary[0] == ['member-cash'], f'Member storage contains foreign rows: {summary[0]}'
            assert all(value == 'member-cash' for value in summary[1]), f'Member replay contains foreign rows: {summary[1]}'
            return 'Signing out from a shared ledger preserved the member’s own browser records and never staged the owner’s records.'
        finally:
            context.close()

    def delayed_family_projection():
        context, page = open_page(browser, 'member')
        pending = []

        def delay_projection(route):
            if route.request.method == 'POST' and route.request.post_data_json.get('action') == 'projection' and not pending:
                pending.append((route, route.fetch()))
            else:
                route.continue_()

        try:
            context.route(backend + '/functions/v1/family-access', delay_projection)
            page.goto(root, wait_until='networkidle')
            close_setup = page.get_by_role('button', name='Close setup')
            if close_setup.is_visible():
                close_setup.click()
            page.locator('button[title="Account"]').click()
            page.get_by_role('button', name='Connected account', exact=True).click()
            for _ in range(40):
                if pending:
                    break
                page.wait_for_timeout(100)
            assert pending and pending[0][1].ok, 'No authorized projection was held'
            page.evaluate('''session => {
                localStorage.setItem('sb-127-auth-token', JSON.stringify(session));
                const channel = new BroadcastChannel('sb-127-auth-token');
                channel.postMessage({event:'SIGNED_IN', session});
                channel.close();
            }''', fixtures['outsider'])
            expect(page.get_by_text('FC12 outside cash', exact=True)).to_be_visible()
            page.evaluate('''() => {
                window.__fc12UnexpectedLedger = false;
                new MutationObserver(() => {
                    if (document.body.innerText.includes('FC12 owner cash')) window.__fc12UnexpectedLedger = true;
                }).observe(document.body, {childList:true, characterData:true, subtree:true});
            }''')
            delayed, response = pending[0]
            delayed.fulfill(response=response)
            # The response and the next browser paints must both complete.
            page.wait_for_load_state('networkidle')
            page.wait_for_timeout(300)
            expect(page.get_by_text('FC12 outside cash', exact=True)).to_be_visible()
            expect(page.get_by_text('FC12 owner cash', exact=True)).to_have_count(0)
            assert not page.evaluate('window.__fc12UnexpectedLedger'), 'The previous account ledger appeared during the transition.'
            return 'An old authorized projection response could not replace the new account’s ledger, even briefly.'
        finally:
            context.close()

    def account_scoped_alert_delivery():
        context, page = open_page(browser, 'member')
        sent = []
        base = 'spenddesk_pending_telegram_alerts_v1'
        member_email = fixtures['member']['user']['email']
        outsider_email = fixtures['outsider']['user']['email']
        key = lambda scope: base + '_' + scope
        entries = {
            base: 'unattributed',
            key(member_email): 'intended-member',
            key(outsider_email): 'unrelated-account',
        }

        def mock_delivery(route):
            if route.request.method == 'POST':
                sent.append((route.request.headers.get('authorization'), route.request.post_data_json['id']))
            route.fulfill(status=200, headers={'Access-Control-Allow-Origin': root,
                'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
                'Access-Control-Allow-Methods': 'POST, OPTIONS'}, json={'delivered': True})

        try:
            context.route(backend + '/functions/v1/telegram-alert', mock_delivery)
            context.add_init_script('''(() => {
                for (const [key, id] of Object.entries(''' + json.dumps(entries) + ''')) {
                    localStorage.setItem(key, JSON.stringify([{id, chatId:'', title:'Synthetic', message:id}]));
                }
            })()''')
            page.goto(root, wait_until='networkidle')
            page.wait_for_function("key => localStorage.getItem(key) === null", arg=key(member_email))
            assert sent == [('Bearer ' + fixtures['member']['access_token'], 'intended-member')]
            remaining = page.evaluate("keys => keys.map(key => JSON.parse(localStorage.getItem(key))[0].id)",
                [base, key(outsider_email)])
            assert remaining == ['unattributed', 'unrelated-account']
            return 'Only the signed-in account’s queued alert was sent. Its session was pinned and other queues were untouched.'
        finally:
            context.close()

    def untrusted_workspace_notification():
        context, page = open_page(browser, 'member')
        try:
            page.goto(root, wait_until='networkidle')
            expect(page.get_by_text('FC12 member cash', exact=True)).to_be_visible()
            page.evaluate('''() => {
                const channel = new BroadcastChannel('spenddesk_workspace_sync');
                channel.postMessage({workspace: {
                    version: 1, updatedAt: Date.now() + 50000,
                    transactions: [{id:'foreign-row', date:new Date().toISOString().slice(0,10),
                        amount:10, type:'cash_expense', category:'Food', paymentMethod:'Cash',
                        notes:'Unexpected browser snapshot', createdAt:Date.now()}]
                }});
                channel.close();
            }''')
            page.wait_for_timeout(400)
            expect(page.get_by_text('FC12 member cash', exact=True)).to_be_visible()
            expect(page.get_by_text('Unexpected browser snapshot', exact=True)).to_have_count(0)
            return 'A local channel message could not supply ledger contents.'
        finally:
            context.close()

    def validated_owner_backup_restore():
        context, page = open_page(browser, 'outsider')
        actor = fixtures['outsider']
        email = actor['user']['email']
        storage = 'money_tracker_transactions_v2_' + email
        rest_url = backend + '/rest/v1/user_workspaces?select=workspace'
        headers = {'Authorization': 'Bearer ' + actor['access_token'], 'apikey': os.environ['ANON_KEY']}

        def cloud():
            with urlopen(Request(rest_url, headers=headers), timeout=5) as response:
                return json.load(response)[0]['workspace']

        def upload(data):
            page.locator('input[type="file"][accept=".json"]').set_input_files({
                'name': 'synthetic-backup.json', 'mimeType': 'application/json',
                'buffer': json.dumps(data).encode(),
            })

        try:
            page.goto(root, wait_until='networkidle')
            expect(page.get_by_text('FC12 outside cash', exact=True)).to_be_visible()
            close_setup = page.get_by_role('button', name='Close setup')
            if close_setup.is_visible():
                close_setup.click()
            page.get_by_role('button', name='Settings', exact=True).first.click()
            page.get_by_role('button', name='Backup, Financial Report & Data', exact=False).click()
            expect(page.get_by_role('button', name='Restore from JSON Backup File')).to_be_visible()
            prior = cloud()
            fixture = {
                'version': '3.0.0', 'exportedAt': '2027-01-01T00:00:00.000Z',
                'transactions': [{'id':'malformed'}], 'lendItems': [],
                'categories': prior['categories'], 'budgetConfig': prior['budgetConfig'], 'alertPhone':'',
            }
            upload(fixture)
            expect(page.get_by_text('The backup format or financial records are invalid.')).to_be_visible()
            assert [row['id'] for row in cloud()['transactions']] == ['outside-cash']
            assert page.evaluate("key => JSON.parse(localStorage.getItem(key)).map(row => row.id)", storage) == ['outside-cash']
            fixture['transactions'] = [{**prior['transactions'][0], 'id':'restored-cash', 'notes':'FC12 restored cash'}]
            upload(fixture)
            expect(page.get_by_text('Restored 1 transactions and settings on this device.')).to_be_visible()
            for _ in range(20):
                persisted = cloud()
                if [row['id'] for row in persisted['transactions']] == ['restored-cash']:
                    break
                page.wait_for_timeout(200)
            assert persisted['owner'] == email
            assert [row['id'] for row in persisted['transactions']] == ['restored-cash']
            assert 'outside-cash' in persisted['deletedTxIds']
            return 'Rejected a malformed backup without changing the ledger, then restored a valid backup under the authenticated owner.'
        finally:
            context.close()

    def branding():
        context, page = open_page(browser)
        try:
            page.goto(root, wait_until='networkidle')
            assert page.title() == 'SpendReserve'
            expect(page.get_by_text('Sign in to continue to SpendReserve')).to_be_visible()
            assert 'SpendDesk' not in page.locator('body').inner_text()
            expect(page.get_by_role('img', name='SpendReserve').first).to_be_visible()
        finally:
            context.close()

    def google_session_storage():
        context, page = open_page(browser)
        owner = fixtures['owner']
        session = dict(owner, provider_token='old-google-access', provider_refresh_token='old-google-refresh')
        context.add_init_script(f'''if (!sessionStorage.getItem('fixture-initialized')) {{
            localStorage.setItem("sb-127-auth-token", {json.dumps(json.dumps(session))});
            localStorage.setItem("spenddesk_google_token", "old-google-access");
            sessionStorage.setItem('fixture-initialized', 'yes');
        }}''')
        try:
            for _ in range(2):
                page.goto(root, wait_until='networkidle')
                expect(page.get_by_text('FC12 owner cash', exact=True)).to_be_visible()
                saved = page.evaluate("JSON.parse(localStorage.getItem('sb-127-auth-token'))")
                assert saved['user']['id'] == owner['user']['id']
                assert 'provider_token' not in saved and 'provider_refresh_token' not in saved
                assert page.evaluate("localStorage.getItem('spenddesk_google_token')") is None
            return 'Migrated browser storage while keeping the authenticated Supabase session across reload.'
        finally:
            context.close()

    def secure_sheets_manager():
        context, page = open_page(browser, 'outsider')
        connected = True
        disconnect_allowed = False
        calls = []
        navigations = []
        page.on('framenavigated', lambda frame: navigations.append(frame.url) if frame == page.main_frame else None)
        headers = {'Access-Control-Allow-Origin': root,
                   'Access-Control-Allow-Headers': 'authorization, apikey, content-type'}

        def google_api(route):
            nonlocal connected
            if route.request.method == 'OPTIONS':
                return route.fulfill(status=204, headers=headers)
            assert route.request.headers['authorization'] == 'Bearer ' + fixtures['outsider']['access_token']
            payload = route.request.post_data_json
            action = payload.get('action')
            calls.append(action or payload['url'])
            if action == 'status':
                return route.fulfill(json={'connected': connected}, headers=headers)
            if action == 'disconnect':
                if not disconnect_allowed:
                    return route.fulfill(status=503, json={'error': 'Disconnect temporarily unavailable.'}, headers=headers)
                connected = False
                return route.fulfill(json={'disconnected': True}, headers=headers)
            if action == 'start':
                return route.fulfill(status=503, json={'error': 'Account chooser test.'}, headers=headers)
            if payload['url'].startswith('https://sheets.googleapis.com/'):
                assert '/spreadsheets/fictional-sheet' in payload['url']
                return route.fulfill(status=503, json={'error': 'Synthetic Sheets write rejected.'}, headers=headers)
            assert payload['url'].startswith('https://www.googleapis.com/drive/v3/files?')
            files = [{'id': 'fictional-sheet', 'name': 'Synthetic budget'}] * 2
            return route.fulfill(json={'body': json.dumps({'files': files}), 'googleStatus': 200,
                                       'contentType': 'application/json'}, headers=headers)

        context.route(backend + '/functions/v1/google-sheets-*', google_api)
        try:
            page.goto(root, wait_until='networkidle')
            close_setup = page.get_by_role('button', name='Close setup')
            if close_setup.is_visible():
                close_setup.click()
            page.get_by_role('button', name='Google Sheets', exact=True).first.click()
            expect(page.get_by_role('heading', name='Google Sheets Manager')).to_be_visible()
            page.get_by_role('button', name='Drive', exact=True).click()
            expect(page.get_by_text('Synthetic budget', exact=True)).to_have_count(1)
            expect(page.get_by_role('heading', name='No Spreadsheet Connected')).to_be_visible()
            page.get_by_role('button', name='Switch account', exact=True).click()
            expect(page.get_by_text('Account chooser test.', exact=True).first).to_be_visible()
            page.get_by_role('button', name='Connect', exact=True).click()
            expect(page.get_by_role('heading', name='Synthetic budget', exact=True)).to_be_visible()
            expect(page.get_by_text('Linked "Synthetic budget". Sync has not been confirmed.', exact=True)).to_be_visible()
            assert any('/spreadsheets/fictional-sheet' in call for call in calls)
            page.get_by_role('button', name='Drive', exact=True).click()
            page.get_by_role('button', name='Disconnect Google account', exact=True).click()
            expect(page.get_by_text('Disconnect temporarily unavailable.', exact=True).first).to_be_visible()
            expect(page.get_by_role('button', name='Switch account', exact=True)).to_be_visible()
            disconnect_allowed = True
            page.get_by_role('button', name='Disconnect Google account', exact=True).click()
            expect(page.get_by_role('button', name='Connect Google Sheets', exact=True)).to_be_visible()
            expect(page.get_by_text('Synthetic budget', exact=True)).to_have_count(0)
            assert calls.count('disconnect') == 2 and 'start' in calls
            assert navigations == [root + '/']
            expect(page.get_by_role('main')).to_have_count(1)
            return 'Secure controls use the authenticated Edge API, keep failed disconnects visible, deduplicate Drive results and require explicit sheet selection.'
        finally:
            context.close()

    spec('Production-rollout origin guard', production_guard)
    spec('Isolated browser: unapproved origin rejected', wrong_rehearsal_origin)
    spec('Isolated browser: signed-out sign-in shell stable', signed_out)
    spec('Isolated browser: combined overview, alert and delegated create', delegated_and_overview)
    spec('Isolated browser: stale delegated draft reports a conflict', stale_browser_write)
    spec('Isolated browser: family sign-out preserves the member ledger', sign_out_from_family)
    spec('Isolated browser: pending projection expires on account change', delayed_family_projection)
    spec('Isolated browser: member switches accounts, returns and reacts to revocation', switch_and_revoke)
    spec('Isolated browser: outsider sees only their own ledger and no approved connections', accounts_isolated)
    spec('Isolated browser: account-scoped Telegram outbox delivery', account_scoped_alert_delivery)
    spec('Isolated browser: workspace notifications cannot replace ledger contents', untrusted_workspace_notification)
    spec('Isolated browser: validated owner backup restore', validated_owner_backup_restore)
    spec('Isolated browser: current SpendReserve branding', branding)
    spec('Isolated browser: Google credentials scrubbed from persistent session', google_session_storage)
    if os.environ.get('VITE_ENABLE_SECURE_GOOGLE_SHEETS') == 'true':
        spec('Isolated browser: secure Sheets Manager and explicit selection', secure_sheets_manager)
    browser.close()
raise SystemExit(int(any(row['status'] == 'FAIL' for row in results)))
