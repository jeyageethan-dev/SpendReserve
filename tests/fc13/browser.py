"""Serve the production bundle and forward every authenticated call to loopback."""
import json
from datetime import date, timedelta
from uuid import uuid4
import mimetypes
import os
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import unquote, urlsplit
from urllib.request import Request, urlopen

from playwright.sync_api import expect, sync_playwright

site = 'https://jeyageethan-dev.github.io'
app = site + '/SpendReserve/app/'
api = 'https://nlomzcogrzaejbwnhmjx.supabase.co'
local = 'http://127.0.0.1:55120'
fixture = json.loads(Path(os.environ['UI_FIXTURE_PATH']).read_text())
artifact = Path(os.environ['FC13_DIST']).resolve()
evidence = Path(os.environ['FC13_EVIDENCE']).resolve()
anon = os.environ['ANON_KEY']
cors = {'Access-Control-Allow-Origin': site, 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*', 'Content-Type': 'application/json'}


def api_request(actor, action, **fields):
    request = Request(local + '/functions/v1/family-access',
                      data=json.dumps(dict(action=action, **fields)).encode(),
                      headers={'apikey': anon, 'Authorization': 'Bearer ' + fixture[actor]['access_token'], 'Content-Type': 'application/json'})
    with urlopen(request, timeout=5) as response:
        return json.load(response)


def intercept(route):
    request = route.request
    url = urlsplit(request.url)
    if request.url.startswith(site + '/SpendReserve/'):
        path = artifact / unquote(url.path.removeprefix('/SpendReserve/'))
        if path.is_dir():
            path /= 'index.html'
        if path.is_file() and path.resolve().is_relative_to(artifact):
            route.fulfill(path=path, content_type=mimetypes.guess_type(path)[0] or 'application/octet-stream')
        else:
            route.fulfill(status=404, body='')
    elif request.url.startswith(api + '/'):
        if request.method == 'OPTIONS':
            route.fulfill(status=204, headers=cors)
            return
        if url.path.startswith('/functions/v1/') and url.path != '/functions/v1/family-access':
            route.fulfill(status=404, headers=cors, body='{}')
            return
        headers = {k: v for k, v in request.headers.items() if k.lower() in ('authorization', 'content-type', 'prefer', 'range')}
        upstream = Request(local + url.path + ('?' + url.query if url.query else ''), data=request.post_data_buffer,
                           method=request.method, headers={**headers, 'apikey': anon})
        try:
            with urlopen(upstream, timeout=6) as response:
                route.fulfill(status=response.status, headers={**cors, **dict(response.headers.items())}, body=response.read())
        except HTTPError as error:
            route.fulfill(status=error.code, headers=cors, body=error.read())
    else:
        route.abort()


def create_onboarding_fixture():
    email = 'fc13-onboarding-' + uuid4().hex + '@example.test'
    password = uuid4().hex + 'aB1!'
    data = {'email': email, 'password': password}
    name = 'FC13 onboarding ' + uuid4().hex[:8]
    service = os.environ['SERVICE_ROLE_KEY']
    with urlopen(Request(local + '/auth/v1/admin/users', data=json.dumps({
            **data, 'email_confirm': True, 'user_metadata': {'full_name': name},
    }).encode(), headers={'apikey': service, 'Authorization': 'Bearer ' + service, 'Content-Type': 'application/json'}), timeout=5):
        pass
    with urlopen(Request(local + '/auth/v1/token?grant_type=password', data=json.dumps(data).encode(),
                         headers={'apikey': anon, 'Content-Type': 'application/json'}), timeout=5) as response:
        fixture['onboarding'] = json.load(response)
    return name


def page_for(browser, actor, width, height, theme):
    context = browser.new_context(viewport={'width': width, 'height': height}, color_scheme=theme, service_workers='block')
    context.route('**/*', intercept)
    context.add_init_script(f"""localStorage.setItem('sb-nlomzcogrzaejbwnhmjx-auth-token', {json.dumps(json.dumps(fixture[actor]))});
      localStorage.setItem('spenddesk_theme', {json.dumps(theme)});""")
    page = context.new_page()
    page.set_default_timeout(10000)
    return context, page


def profile(page):
    page.locator('#native-shell [data-pop="account"]:visible').first.click()


def capture(page, name):
    toast = page.locator('.sd109-toast').filter(has_text='Unable to verify Google connection')
    if toast.is_visible():
        toast.get_by_role('button', name='Dismiss notification').click()
        expect(toast).to_be_hidden()
    page.screenshot(path=evidence / (name + '.png'), animations='disabled')


def verify_workspace_layout(browser):
    views = [
        ('settings', 'Settings', '.main > main', '.ns-content-heading'),
        ('records', 'Transactions', '.main > .workspace', '.workspace-inner > .row.between:has(> .heading)'),
        ('analytics', 'Analytics', '.main > .workspace', '.inner > .row.between:has(> h2)'),
        ('lending', 'Lend & Borrow', '.main > .content', '.periodhead'),
        ('integrations', 'Google Sheets', '.main > main', '.ns-content-heading'),
        ('integrations&from=settings&sub=overview', 'Google Sheets', '.main > main', '.ns-content-heading'),
        ('family-connect', 'Family Connect', '.fc-page', '.fc-page > .fc-header'),
        ('settings&sub=appearance', 'Appearance', '.main > main', '.ns-content-heading'),
        ('settings&sub=inbox', 'Notification history', '.main > main', '.ns-content-heading'),
        ('integrations&layoutConnected=1', 'Google Sheets', '.main > main', '.ns-content-heading'),
        ('integrations&sub=sheetSettings', 'Spreadsheet settings', '.main > main', '.ns-content-heading'),
    ]
    metrics = """([column, row, heading]) => {
      const box = column.getBoundingClientRect(), style = getComputedStyle(column);
      const start = parseFloat(style.paddingLeft), end = parseFloat(style.paddingRight);
      const titleRow = row.getBoundingClientRect(), title = heading.getBoundingClientRect();
            return {
        left: box.x + start, width: box.width - start - end, row: titleRow.x, top: titleRow.y,
        titleCenter: title.y + title.height / 2,
        font: getComputedStyle(heading).fontSize, weight: getComputedStyle(heading).fontWeight,
                animation: style.animationName,
        overflow: document.documentElement.scrollWidth > innerWidth
      };
    }"""
    for width, height, theme in [(1920, 990, 'light'), (1440, 900, 'dark'), (820, 1000, 'light'), (390, 844, 'dark'), (390, 844, 'light')]:
        sidebar = 220 if width >= 900 else 0
        gutter = 24 if width >= 900 else 14
        expected_width = min(width - sidebar, 1200) - 2 * gutter
        expected_left = (width - expected_width + sidebar) / 2
        context, page = page_for(browser, 'owner', width, height, theme)
        page.goto(app + '?route=dashboard', wait_until='domcontentloaded')
        expect(page.locator('#ns-dashboard').get_by_text('Cash wallet', exact=True).first).to_be_visible()
        expect(page.locator('#ns-dashboard').get_by_role('heading', name='Dashboard', exact=True)).to_have_count(0)
        def sheets_status(route):
            request = route.request
            if request.method == 'POST' and request.post_data_json.get('action') == 'status':
                route.fulfill(status=200, headers=cors, json={
                    'google': 'connected', 'sheets': {
                        'configured': True, 'available': True, 'state': 'ready', 'title': 'Synthetic spreadsheet',
                        'auto': True, 'history': [], 'url': 'https://docs.google.com/spreadsheets/d/synthetic-layout/edit',
                    },
                    'drive': {'available': False, 'versions': []}, 'telegram': {'linked': False},
                })
            else:
                route.fallback()

        reference = None
        for route, name, column_selector, row_selector in views:
            root = page.locator('#ns-' + route.split('&')[0])
            connected = route in ('integrations&layoutConnected=1', 'integrations&sub=sheetSettings')
            if connected:
                page.route(api + '/functions/v1/spenddesk-managed-sheets', sheets_status)
            page.goto(app + '?route=' + route, wait_until='domcontentloaded')
            expect(root).to_be_visible()
            row = root.locator(row_selector).first
            title = row.get_by_text(name, exact=True)
            if route == 'lending':
                title = row.locator('h2')
            expect(title).to_be_visible()
            if name == 'Family Connect':
                expect(root.get_by_role('heading', name='Connections')).to_be_visible()
                expect(root).to_have_css('background-color', 'rgb(5, 5, 6)' if theme == 'dark' else 'rgb(227, 233, 229)')
            column = root.locator(column_selector).first
            # The heading can be visible during the route's initial transition.
            root_selector = '#ns-' + route.split('&')[0]
            try:
                page.wait_for_function("""([selector, left]) => {
                    const row = document.querySelector(selector);
                    return row && Math.abs(row.getBoundingClientRect().x - left) <= 2;
                }""", arg=[root_selector + ' ' + row_selector, expected_left])
            except Exception as error:
                raise AssertionError((route, width, theme, expected_left, row.bounding_box())) from error
            actual = page.evaluate(metrics, [column.element_handle(), row.element_handle(), title.element_handle()])
            assert actual['animation'] not in ('scforward', 'screverse'), (route, width, theme, actual)
            assert not actual['overflow'], (route, width, theme, actual)
            if reference is None:
                assert abs(actual['width'] - expected_width) <= 2, (width, theme, actual)
                assert abs(actual['left'] - expected_left) <= 2, (width, theme, actual)
                reference = actual
            for key in ['left', 'width', 'row', 'top', 'titleCenter']:
                assert abs(reference[key] - actual[key]) <= 2, (route, width, theme, key, reference, actual)
            assert (reference['font'], reference['weight']) == (actual['font'], actual['weight']), (route, width, theme, actual)
            if width == 1920 and route in ('settings', 'integrations', 'family-connect'):
                capture(page, 'aligned-' + route)
            if route == 'integrations&layoutConnected=1':
                expect(root.get_by_text('Synthetic spreadsheet', exact=True)).to_be_visible()
                if width == 1920:
                    capture(page, 'aligned-google-sheets-connected')
            if connected:
                page.unroute(api + '/functions/v1/spenddesk-managed-sheets', sheets_status)
        context.close()
        print(f'PASS workspace widths, titles, theme and overflow at {width}px {theme}')

with sync_playwright() as playwright:
    use_webkit = os.environ.get('FC13_BROWSER') == 'webkit'
    browser = playwright.webkit.launch() if use_webkit else playwright.chromium.launch(
        headless=True, executable_path=os.environ.get('FC12_CHROMIUM_EXECUTABLE'))
    onboarding_name = create_onboarding_fixture()
    context, page = page_for(browser, 'onboarding', 390, 900, 'light')
    page.goto(app + '?route=family-connect', wait_until='networkidle')
    expect(page.get_by_role('heading', name='Manage together, stay separate.')).to_be_visible()
    capture(page, 'mobile-onboarding')
    page.get_by_role('button', name='Connect an account').click()
    connect_sheet = page.get_by_role('dialog', name='Connect account')
    expect(connect_sheet).to_be_visible()
    connect_sheet.evaluate('e => Promise.all(e.getAnimations().map(animation => animation.finished))')
    rect = connect_sheet.bounding_box()
    assert abs(900 - rect['y'] - rect['height']) <= 2, 'Connect should open from the bottom'
    capture(page, 'mobile-connect')
    context.close()
    print('PASS first-visit onboarding and mobile connect sheet')

    view = {'read': True, 'create': False, 'edit': False, 'delete': False}
    api_request('onboarding', 'send_request', email=fixture['member']['user']['email'], direction='access', permissions=view)
    context, page = page_for(browser, 'member', 1400, 1040, 'light')
    errors = []
    documents = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('request', lambda request: documents.append(request.url) if request.resource_type == 'document' else None)
    page.goto(app, wait_until='networkidle')
    expect(page.locator('html')).to_have_attribute('data-native-shell-ready', 'true')
    expect(page.locator('#ns-dashboard').get_by_text('FC12 member cash', exact=True)).to_be_visible()
    page.get_by_role('button', name='Notification history', exact=False).click()
    inbox = page.locator('#sr-inbox')
    expect(inbox.get_by_role('button', name='Accept', exact=True).first).to_be_visible()
    expect(page.locator('#native-shell .ns-subpage-back')).to_have_count(0)
    header = page.locator('#native-shell .sd-dashboard-header')
    back = page.locator('#ns-settings .ns-content-heading').get_by_role('button', name='Back')
    expect(back).to_be_visible()
    assert back.bounding_box()['y'] >= header.bounding_box()['y'] + header.bounding_box()['height'] + 12
    assert back.evaluate("e => getComputedStyle(e).borderRadius") == '50%'
    expect(page.get_by_text('Loading alerts…', exact=True)).to_have_count(0)
    capture(page, 'desktop-notification')
    back.click()
    expect(page.locator('#ns-dashboard')).to_be_visible()
    page.get_by_role('button', name='Notification history', exact=False).click()
    expect(inbox.get_by_role('button', name='Accept', exact=True).first).to_be_visible()
    expect(page.get_by_text('Loading alerts…', exact=True)).to_have_count(0)
    back.click()
    expect(page.locator('#ns-dashboard')).to_be_visible()
    controls = header.locator('[data-pop], .sr-bell')
    header_layout = "(nodes) => nodes.map(node => [node.dataset.pop, getComputedStyle(node).display])"
    original_header = controls.evaluate_all(header_layout)
    page.locator('#native-shell [data-page="Settings"]:visible').first.click()
    settings_page = page.locator('#ns-settings')
    settings_page.locator('[data-a="go:appearance"]').click()
    expect(settings_page.get_by_role('heading', name='Appearance', exact=True)).to_be_visible()
    expect(header.get_by_role('button', name='Calendar')).to_be_visible()
    assert controls.evaluate_all(header_layout) == original_header
    settings_page.locator('.ns-content-heading').get_by_role('button', name='Back').click()
    expect(settings_page.get_by_role('heading', name='Settings', exact=True)).to_be_visible()
    settings_page.locator('.ns-content-heading').get_by_role('button', name='Back').click()
    expect(page.locator('#ns-dashboard')).to_be_visible()
    profile(page)
    expect(page.get_by_text('New', exact=True)).to_be_visible()
    capture(page, 'desktop-profile')
    page.get_by_role('button', name='Family Connect').click()
    family = page.locator('#ns-family-connect')
    expect(family.get_by_role('heading', name='Connections')).to_be_visible()
    expect(family.get_by_role('button', name='Permissions for FC12 owner')).to_be_visible()
    expect(page.locator('dialog[open]')).to_have_count(0)
    capture(page, 'desktop-light')
    family.get_by_role('button', name='Permissions for FC12 owner').click()
    access = page.get_by_role('dialog', name='Permissions')
    expect(access.get_by_role('button', name='Shared with me')).to_have_attribute('aria-pressed', 'true')
    expect(access.get_by_text('Only the account owner can change these permissions.')).to_be_visible()
    capture(page, 'desktop-permissions-received')
    access.get_by_role('button', name='Shared by me').click()
    expect(access.get_by_role('heading', name='No access shared')).to_be_visible()
    capture(page, 'desktop-permissions-shared')
    expect(access.get_by_role('button', name='Manage access')).to_have_count(0)
    access.get_by_role('button', name='Close').click()
    expect(family.get_by_label('More actions for FC12 owner')).to_have_count(0)
    expect(family.get_by_role('button', name='Switch account')).to_be_visible()
    expect(family.get_by_role('button', name='Manage access')).to_have_count(0)
    expect(family.get_by_role('button', name='Disconnect account')).to_have_count(0)
    capture(page, 'desktop-received-only-actions')
    profile(page)
    expect(page.get_by_role('button', name='Sign out')).to_be_visible()
    profile(page)
    family.get_by_role('button', name='Connection request', exact=False).click()
    expect(inbox.get_by_role('button', name='Accept', exact=True).first).to_be_visible()
    capture(page, 'desktop-incoming')
    accept_rect = inbox.get_by_role('button', name='Accept', exact=True).first.bounding_box()
    decline_rect = inbox.get_by_role('button', name='Decline', exact=True).first.bounding_box()
    assert abs(accept_rect['y'] - decline_rect['y']) <= 1, 'Notification actions should be side by side'
    assert abs(accept_rect['width'] - decline_rect['width']) <= 1, 'Notification actions should be equal width'
    inbox.get_by_role('button', name='Accept', exact=True).first.click()
    expect(page.get_by_role('dialog', name='Review access')).to_be_visible()
    assert 'route=settings&sub=inbox' in page.url
    page.get_by_role('dialog', name='Review access').get_by_role('button', name='Close').click()
    page.evaluate('history.back()')
    expect(family.get_by_role('heading', name='Family Connect')).to_be_visible()
    family.get_by_role('button', name='Connect', exact=True).click()
    dialog = page.get_by_role('dialog', name='Connect account')
    expect(dialog.get_by_role('button', name='Continue request')).to_be_disabled()
    expect(dialog.get_by_role('radio', name='Access another account')).to_be_checked()
    assert dialog.bounding_box()['height'] < 650, 'Oversized Connect dialog'
    capture(page, 'desktop-connect')
    dialog.get_by_role('radio', name='Share my account').check()
    dialog.get_by_role('textbox').fill(fixture['owner']['user']['email'])
    dialog.get_by_role('button', name='Continue invitation').click()
    expect(dialog.get_by_role('radio', name='View only')).to_be_checked()
    dialog.get_by_role('radio', name='View & manage').check()
    expect(dialog.get_by_role('switch', name='Delete transactions')).to_have_count(0)
    capture(page, 'desktop-permissions')
    page.keyboard.press('Escape')
    delayed = []
    def hold_projection(route):
        request = route.request
        if request.method == 'POST' and request.post_data_json.get('action') == 'projection':
            delayed.append(route)
        else:
            route.fallback()
    page.route(api + '/functions/v1/family-access', hold_projection)
    switch = family.get_by_role('button', name='Switch account')
    switch.click()
    expect(switch).to_have_attribute('aria-busy', 'true')
    expect(switch.locator('.fc-spinner')).to_be_visible()
    expect(family.get_by_text('Loading Family Connect…', exact=True)).to_have_count(0)
    assert len(delayed) == 1
    intercept(delayed.pop())
    page.unroute(api + '/functions/v1/family-access', hold_projection)
    expect(family.get_by_text('Connected · Active', exact=True)).to_be_visible()
    sidebar_profile = page.locator('#native-shell .sd-dashboard-sidebar .profile')
    expect(sidebar_profile.locator('.copy b')).to_have_text('FC12 owner')
    expect(sidebar_profile.locator('.copy .tiny')).to_have_text('Shared account')
    page.locator('#native-shell [data-page="Dashboard"]:visible').first.click()
    expect(page.locator('#ns-dashboard').get_by_text('FC12 owner cash', exact=True)).to_be_visible()
    expect(page.locator('#ns-dashboard').get_by_text('FC12 member cash', exact=True)).to_have_count(0)
    expect(page.locator('html')).to_have_class(__import__('re').compile('fc-shared'))
    expect(page.locator('.fc-shared-indicator')).to_have_count(0)
    lending = page.locator('#native-shell [data-page="Lend & Borrow"]:visible').first
    expect(lending).to_be_visible()
    lending.click()
    expect(page.locator('.sd109-toast-message')).to_have_text('Access denied')
    expect(page.locator('#ns-lending')).to_be_hidden()
    page.get_by_role('button', name='Dismiss notification').click()
    page.locator('#ns-dashboard button[data-dialog="Expense"]:visible').first.click()
    page.locator('#ns-dashboard #sd5amount').fill('17.50')
    expense_note = 'FC13 expense ' + uuid4().hex[:8]
    page.locator('#ns-dashboard #sd5desc').fill(expense_note)
    with page.expect_response(lambda response: response.request.method == 'POST' and
                              response.url.endswith('/functions/v1/family-access') and
                              response.request.post_data_json.get('action') == 'delegated_transaction') as save:
        page.locator('#ns-dashboard .c1x-sheet button[data-act="save"]').click()
    assert save.value.status == 200, save.value.text()
    expect(page.locator('.sd109-toast-message')).to_have_text('Transaction saved')
    expect(page.locator('#ns-dashboard').get_by_text(expense_note, exact=True)).to_be_visible()
    page.locator('#native-shell [data-page="Transactions"]:visible').first.click()
    expect(page.locator('#ns-records')).to_be_visible()
    expect(page.locator('#ns-records').get_by_role('button', name=expense_note, exact=False)).to_be_visible()
    page.locator('#native-shell [data-page="Analytics"]:visible').first.click()
    expect(page.locator('#ns-analytics')).to_be_visible()
    pending_directory = []
    def hold_directory(route):
        request = route.request
        if request.method == 'POST' and request.post_data_json.get('action') == 'directory':
            pending_directory.append(route)
        else:
            route.fallback()
    page.route(api + '/functions/v1/family-access', hold_directory)
    profile(page)
    switcher = page.locator('.fc-profile-switch')
    expect(switcher).to_be_hidden()
    toggle = page.locator('.sd-native-profile').get_by_role('button', name='Switch account')
    assert toggle.count() == 1
    for held in pending_directory:
        intercept(held)
    page.unroute(api + '/functions/v1/family-access', hold_directory)
    expect(toggle.locator('.fc-switch-mark')).to_have_text('')
    expect(toggle.locator('.fc-switch-mark svg')).to_be_visible()
    toggle.click()
    expect(switcher).to_be_visible()
    nav_before = page.locator('#native-shell .ns-side').bounding_box()
    switcher.get_by_role('button', name='FC12 member Personal').click()
    expect(page.locator('#ns-analytics')).to_be_visible()
    expect(page.locator('html')).not_to_have_class(__import__('re').compile('fc-shared'))
    expect(sidebar_profile.locator('.copy b')).to_have_text('FC12 member')
    expect(sidebar_profile.locator('.copy .tiny')).to_have_text('Personal account')
    assert page.locator('#native-shell .ns-side').bounding_box() == nav_before
    page.locator('#native-shell [data-page="Dashboard"]:visible').first.click()
    expect(page.locator('#ns-dashboard').get_by_text('FC12 member cash', exact=True)).to_be_visible()
    assert not page.locator('#ns-dashboard').get_by_text(expense_note, exact=True).count()
    assert len(documents) == 1, documents
    assert not errors, errors
    context.close()
    print('PASS desktop page, profile badge, dialog, presets, cross-view switching and single document')

    for name, width, height, theme in [('mobile-dark', 390, 844, 'dark'), ('tablet-light', 820, 1080, 'light')]:
        context, page = page_for(browser, 'member', width, height, theme)
        page.goto(app + '?route=family-connect', wait_until='networkidle')
        expect(page.get_by_role('heading', name='Connections')).to_be_visible()
        capture(page, name)
        assert page.locator('.fc-workspace').evaluate('(e) => e.scrollWidth <= e.clientWidth'), 'Horizontal overflow'
        assert page.locator('#ns-family-connect').evaluate('(e) => getComputedStyle(e).backgroundColor') == ('rgb(5, 5, 6)' if theme == 'dark' else 'rgb(227, 233, 229)')
        if name == 'mobile-dark':
            page.get_by_role('button', name='Permissions for FC12 owner', exact=True).click()
            permissions_sheet = page.get_by_role('dialog', name='Permissions')
            expect(permissions_sheet).to_be_visible()
            permissions_sheet.evaluate('e => Promise.all(e.getAnimations().map(animation => animation.finished))')
            rect = permissions_sheet.bounding_box()
            assert abs(height - rect['y'] - rect['height']) <= 2, 'Permissions should open from the bottom'
            permissions_sheet.get_by_role('button', name='Close').click()
            profile(page)
            menu = page.locator('#native-shell > .sd-native-header-pop')
            toggle = menu.get_by_role('button', name='Switch account')
            expect(toggle).to_be_visible()
            assert menu.bounding_box()['width'] <= 272
            expect(menu.locator('.fc-profile-switch')).to_be_hidden()
            dock = page.locator('#native-shell .ns-bottom')
            before = dock.bounding_box()
            toggle.click()
            capture(page, 'mobile-switcher')
            menu.get_by_role('button', name='FC12 owner', exact=False).click()
            expect(page.locator('html')).to_have_class(__import__('re').compile('fc-shared'))
            expect(page.locator('#native-shell .sd-dashboard-header [data-pop="account"]')).to_have_attribute(
                'aria-label', 'Account: FC12 owner, Shared account')
            assert dock.bounding_box() == before
            expect(page.locator('#native-shell .ns-bottom [data-pop="add"]')).to_be_visible()
            page.locator('#native-shell [data-page="Lend & Borrow"]:visible').first.click()
            expect(page.locator('.sd109-toast-message')).to_have_text('Access denied')
            toast_node = page.locator('.sd109-toast')
            toast_node.evaluate('element => Promise.all(element.getAnimations().map(animation => animation.finished))')
            toast = toast_node.bounding_box()
            add = dock.locator('.ns-add-circle').bounding_box()
            assert toast['y'] + toast['height'] <= add['y'] - 6
            capture(page, 'mobile-access-denied')
            expect(page.get_by_role('heading', name='Connections')).to_be_visible()
        context.close()
        print(f'PASS {name} theme, direct route and layout')
    context, page = page_for(browser, 'owner', 1400, 1040, 'light')
    page.goto(app + '?route=family-connect', wait_until='networkidle')
    page.get_by_label('More actions for FC12 member', exact=True).click()
    expect(page.get_by_role('button', name='Disconnect account', exact=True)).to_be_visible()
    expect(page.get_by_role('button', name='Switch account', exact=True)).to_have_count(0)
    page.get_by_role('button', name='Manage access', exact=True).click()
    editor = page.get_by_role('dialog', name='Manage access')
    expect(editor.get_by_text('FC12 member', exact=True)).to_be_visible()
    expect(editor.get_by_role('button', name='Save changes')).to_be_disabled()
    read_access = page.get_by_role('switch', name='View financial records')
    expect(read_access).to_be_checked()
    expect(read_access.locator('+ .fc-toggle-track')).to_have_css('background-color', 'rgb(50, 107, 86)')
    read_label = read_access.locator('xpath=ancestor::label')
    track = read_access.locator('+ .fc-toggle-track')
    label_bounds = read_label.bounding_box()
    track_bounds = track.bounding_box()
    assert abs((label_bounds['y'] + label_bounds['height'] / 2) - (track_bounds['y'] + track_bounds['height'] / 2)) <= 1
    page.get_by_role('switch', name='Edit transactions').uncheck()
    page.get_by_role('switch', name='Delete transactions').uncheck()
    expect(page.get_by_role('button', name='Save changes')).to_be_visible()
    lending_access = page.get_by_role('switch', name='View lending and borrowing')
    expect(lending_access).to_be_visible()
    expect(lending_access).not_to_be_checked()
    page.get_by_role('button', name='Save changes').click()
    toast = page.locator('.sd109-toast')
    expect(toast).to_have_text('Permissions saved.')
    expect(page.get_by_role('dialog', name='Permissions').get_by_role('button', name='Shared by me')).to_have_attribute('aria-pressed', 'true')
    toast.evaluate('element => Promise.all(element.getAnimations().map(animation => animation.finished))')
    box = toast.bounding_box()
    assert box is not None and 15 <= 1040 - box['y'] - box['height'] <= 30
    assert 785 <= box['x'] + box['width'] / 2 <= 835
    capture(page, 'desktop-member-access')
    toast.get_by_role('button', name='Dismiss notification').click()
    expect(toast).to_be_hidden()
    context.close()
    print('PASS owner member details and permission toggles')
    owner_id = fixture['owner']['user']['id']
    member_id = fixture['member']['user']['id']
    connection = next(row for row in api_request('owner', 'directory')['connections']
                      if row['owner_id'] == owner_id and row['member_id'] == member_id and row['status'] == 'active')
    owner_headers = {'apikey': anon, 'Authorization': 'Bearer ' + fixture['owner']['access_token'], 'Content-Type': 'application/json'}
    with urlopen(Request(local + '/rest/v1/user_workspaces?select=workspace&user_id=eq.' + owner_id,
                         headers=owner_headers), timeout=5) as response:
        original = json.load(response)[0]['workspace']
    loan_name = 'Shared loan ' + uuid4().hex[:8]
    item = {'id': str(uuid4()), 'type': 'lent', 'personName': loan_name, 'amount': 45,
            'thingsOrReason': 'Synthetic lending entry', 'status': 'pending',
            'date': original['transactions'][0]['date'], 'createdAt': original['updatedAt'] + 1}
    updated = {**original, 'updatedAt': original['updatedAt'] + 1, 'lendItems': [item]}
    with urlopen(Request(local + '/rest/v1/rpc/spenddesk_compare_save_v203',
                         data=json.dumps({'p_user_id': owner_id, 'p_expected': original, 'p_next': updated}).encode(),
                         headers=owner_headers), timeout=5) as response:
        assert json.load(response) == 'saved'
    assert api_request('member', 'projection', owner_id=owner_id, scope='native')['workspace']['lendItems'] == []
    api_request('owner', 'update_permissions', connection_id=connection['id'], permissions={**view, 'lending': True})
    context, page = page_for(browser, 'member', 1400, 1040, 'light')
    page.goto(app + '?route=family-connect', wait_until='networkidle')
    page.locator('#ns-family-connect').get_by_role('button', name='Switch account').click()
    expect(page.locator('html')).to_have_class(__import__('re').compile('fc-shared'))
    page.locator('#native-shell [data-page="Dashboard"]:visible').first.click()
    expense = page.locator('#ns-dashboard button[data-dialog="Expense"]:visible').first
    expect(expense).to_be_visible()
    expense.click()
    expect(page.locator('.sd109-toast-message')).to_have_text('Access denied')
    expect(page.locator('#ns-dashboard .c1x-sheet')).to_have_count(0)
    page.locator('#ns-dashboard').get_by_text('FC12 owner cash', exact=True).click()
    delete = page.locator('#ns-dashboard button[data-sd5-sheet-delete]')
    expect(delete).to_be_visible()
    delete.click()
    expect(page.locator('.sd109-toast-message')).to_have_text('Access denied')
    expect(page.get_by_role('dialog', name='Delete transaction?')).to_have_count(0)
    page.locator('#ns-dashboard .sd5-sheet-close').click()
    page.locator('#native-shell [data-page="Lend & Borrow"]:visible').first.click()
    expect(page.locator('#ns-lending')).to_be_visible()
    expect(page.locator('#ns-lending').get_by_text(loan_name, exact=True).first).to_be_visible()
    lend_add = page.locator('#ns-lending').get_by_role('button', name='Lend money', exact=True)
    expect(lend_add).to_be_visible()
    lend_add.click()
    expect(page.locator('.sd109-toast-message')).to_have_text('Access denied')
    expect(page.get_by_role('menuitem', name='Lend money')).to_have_count(0)
    capture(page, 'desktop-shared-lending')
    context.close()
    print('PASS explicit lending permission opens the shared read-only route')
    yesterday = {**original['transactions'][0], 'id': str(uuid4()), 'type': 'cash_added',
                 'amount': 120, 'paymentMethod': 'Cash', 'date': (date.today() - timedelta(days=1)).isoformat()}
    renamed = {**updated, 'updatedAt': updated['updatedAt'] + 1,
               'profile': {**updated['profile'], 'name': 'Updated profile name'},
               'transactions': [*updated['transactions'], yesterday]}
    with urlopen(Request(local + '/rest/v1/rpc/spenddesk_compare_save_v203',
                         data=json.dumps({'p_user_id': owner_id, 'p_expected': updated, 'p_next': renamed}).encode(),
                         headers=owner_headers), timeout=5) as response:
        assert json.load(response) == 'saved'
    assert api_request('member', 'directory')['names'][owner_id] == 'Updated profile name'
    context, page = page_for(browser, 'owner', 1400, 1040, 'light')
    page.goto(app + '?route=settings&sub=account', wait_until='networkidle')
    google_notice = page.locator('.sd109-toast').filter(has_text='Unable to verify Google connection')
    if google_notice.is_visible():
        google_notice.get_by_role('button', name='Dismiss notification').click()
        expect(google_notice).to_be_hidden()
    page.locator('#ns-settings').get_by_role('button', name='Edit profile').click()
    page.locator('#scname').fill('Renamed in Settings')
    page.locator('#ns-settings .dialog [data-a="save"]').click()
    expect(page.locator('.sd109-toast-message')).to_have_text('Profile name saved')
    expect(page.locator('#ns-settings .dialog')).to_have_count(0)
    expect(page.locator('#native-shell .sd-dashboard-sidebar .profile')).to_contain_text('Renamed in Settings')
    assert api_request('member', 'directory')['names'][owner_id] == 'Renamed in Settings'
    profile(page)
    expect(page.locator('#native-shell .sd-native-profile').get_by_text('Renamed in Settings', exact=True)).to_be_visible()
    page.locator('#native-shell [data-sd-account="family"]').click()
    expect(page.locator('#ns-family-connect').get_by_role('heading', name='Connections')).to_be_visible()
    page.locator('#native-shell [data-page="Dashboard"]:visible').first.click()
    carry = page.get_by_role('dialog', name='Continue yesterday’s balance?')
    expect(carry).to_be_visible()
    carry.get_by_role('button', name='Not now').click()
    expect(carry).to_be_hidden()
    context.close()
    print('PASS saved profile name across account surfaces and yesterday carry prompt on Dashboard return')
    context, page = page_for(browser, 'member', 390, 844, 'light')
    page.goto(app + '?route=settings&sub=inbox', wait_until='networkidle')
    request_card = page.locator('#sr-inbox article').filter(has_text=f'{onboarding_name} requested access')
    request_card.get_by_role('button', name='Accept').click()
    page.get_by_role('dialog', name='Review access').get_by_role('button', name='Accept connection').click()
    expect(page.locator('.sd109-toast-message')).to_have_text('Connection accepted.')
    expect(request_card.get_by_role('button', name='Accept')).to_have_count(0)
    assert 'route=settings&sub=inbox' in page.url
    context.close()
    print('PASS mobile invitation acceptance stays in Notification history')
    context, page = page_for(browser, 'owner', 390, 844, 'light')
    page.goto(app + '?route=family-connect', wait_until='networkidle')
    page.get_by_role('button', name='Permissions for FC12 member', exact=True).click()
    page.get_by_role('button', name='Shared by me').click()
    page.get_by_role('button', name='Manage access').click()
    editor = page.get_by_role('dialog', name='Manage access')
    editor.get_by_label('Access level').select_option('none')
    editor.get_by_role('button', name='Save changes').click()
    expect(page.get_by_role('heading', name='No access shared')).to_be_visible()
    expect(page.locator('.sd109-toast')).to_have_text('Permissions saved.')
    try:
        api_request('member', 'projection', owner_id=owner_id, scope='native')
        raise AssertionError('Read access remained after saving No access')
    except HTTPError as failure:
        assert failure.code == 403
    capture(page, 'mobile-no-access-saved')
    context.close()
    print('PASS saving No access removes the member’s projection access')
    api_request('member', 'send_request', direction='share', permissions=view,
                email=fixture['owner']['user']['email'])
    reverse_request = next(request for request in api_request('owner', 'directory')['requests']
                           if request['owner_id'] == member_id and request['requester_id'] == owner_id
                           and request['direction'] == 'share' and request['status'] == 'pending')
    api_request('owner', 'respond_request', request_id=reverse_request['id'], decision='approve')
    context, page = page_for(browser, 'owner', 1400, 1040, 'light')
    page.goto(app + '?route=family-connect', wait_until='networkidle')
    page.get_by_label('More actions for FC12 member', exact=True).click()
    page.get_by_role('button', name='Disconnect account', exact=True).click()
    disconnect = page.get_by_role('dialog', name='Disconnect account')
    expect(disconnect.get_by_text('You’ll keep the access FC12 member shared with you.', exact=False)).to_be_visible()
    disconnect.get_by_role('button', name='Disconnect', exact=True).click()
    expect(page.locator('.sd109-toast')).to_have_text('Account disconnected.')
    expect(disconnect).to_be_hidden()
    expect(page.get_by_label('More actions for FC12 member', exact=True)).to_have_count(0)
    expect(page.get_by_role('button', name='Switch account', exact=True)).to_be_visible()
    expect(page.get_by_role('button', name='Manage access', exact=True)).to_have_count(0)
    expect(page.get_by_role('button', name='Disconnect account', exact=True)).to_have_count(0)
    assert api_request('owner', 'projection', owner_id=member_id, scope='native')['permissions']['read'] is True
    owned = next(row for row in api_request('owner', 'directory')['connections']
                 if row['owner_id'] == owner_id and row['member_id'] == member_id)
    assert owned['status'] == 'revoked'
    context.close()
    print('PASS owner disconnect removes the outgoing grant and preserves reverse access')
    context, page = page_for(browser, 'member', 390, 844, 'light')
    page.goto(app + '?route=settings&sub=inbox', wait_until='networkidle')
    expect(page.locator('#sr-inbox .sr-history-segments')).to_be_visible()
    api_request('outsider', 'send_request', direction='access', permissions=view,
                email=fixture['member']['user']['email'])
    expect(page.locator('#sr-inbox article').filter(has_text='FC12 outsider requested access')).to_be_visible(timeout=13000)
    expect(page.get_by_text('Loading alerts…', exact=True)).to_have_count(0)
    context.close()
    print('PASS new notifications appear in the open history through a background refresh')
    verify_workspace_layout(browser)
    browser.close()
