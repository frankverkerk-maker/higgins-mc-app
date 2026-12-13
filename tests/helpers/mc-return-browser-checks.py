"""Synthetic browser evidence only; no listener, provider, DB, RP or biometrics."""
import json
import sys
from urllib.parse import parse_qs, urlsplit
from playwright.sync_api import sync_playwright

CC = 'https://higginsmc-fzaggof9.manus.space'
MC = 'https://higgins-dash-bbdpujw2.manus.space'
REQUEST_ID = 'browser_request_0123456789abcdef'
SETTINGS = CC + '/settings'
AUTHORIZE = MC + '/api/device/return/authorize?requestId=' + REQUEST_ID
BUNDLE = sys.argv[1]
checks = []
errors = []
logs = []
requests = {'cc_html': 0, 'popup_html': 0, 'blocked': 0, 'external': 0}
success_counts = []
unexpected_fetches = 0
route_state = {'coop': False}

HTML = '''<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="data:,"><title>Synthetic CC browser fixture</title>
<style>html,body{margin:0;padding:0;background:#0a0c0e;color:#e8edf2;font-family:Arial,sans-serif}
*{box-sizing:border-box}button{font-family:inherit}#root{width:100%}</style>
</head><body><div id="root"></div></body></html>'''
POPUP_HTML = '''<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="data:,"></head>
<body>MC authorization boundary: synthetic HTML only; no personal passkey performed.</body></html>'''


def check(ok, label):
    if not ok:
        # Never include URL, bodies, storage records, state, verifier or tokens.
        raise AssertionError('MC_RETURN_BROWSER_CHECK_FAILED: ' + label)


def record(label):
    checks.append(label)


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/chromium', headless=True,
        args=['--no-sandbox', '--disable-background-networking', '--disable-component-update', '--no-first-run'])
    context = browser.new_context(viewport={'width': 375, 'height': 900}, service_workers='block')

    def fulfill(route):
        request = route.request
        parsed = urlsplit(request.url)
        origin = parsed.scheme + '://' + parsed.netloc
        if request.method == 'GET' and request.is_navigation_request() and request.url == SETTINGS:
            requests['cc_html'] += 1
            route.fulfill(status=200, content_type='text/html', body=HTML)
        elif request.method == 'GET' and request.is_navigation_request() and origin == MC and parsed.path == '/api/device/return/authorize' and not parsed.fragment and parse_qs(parsed.query) == {'requestId': [REQUEST_ID]} and request.url == AUTHORIZE:
            requests['popup_html'] += 1
            headers = {'Cross-Origin-Opener-Policy': 'same-origin'} if route_state['coop'] else {}
            route.fulfill(status=200, content_type='text/html', body=POPUP_HTML, headers=headers)
        else:
            requests['blocked'] += 1
            if origin not in [CC, MC]:
                requests['external'] += 1
            # Every other request is blocked before reaching HTTP, never continued.
            route.abort()

    context.route('**/*', fulfill)

    def observe(page):
        page.on('pageerror', lambda _error: errors.append('page-error'))
        page.on('console', lambda message: logs.append(message.text))
        page.set_default_timeout(5000)

    context.on('page', observe)
    page = context.new_page()

    def f(expression):
        return page.evaluate('() => { const f=window.__returnFixture; ' + expression + ' }')

    def snapshot():
        return f('return f.summary();')

    def cleanup_check(label):
        global unexpected_fetches
        summary = snapshot()
        unexpected_fetches += summary['unexpectedFetches']
        check(not summary['failures'], label + ': fixture assertions')
        check(summary['unexpectedFetches'] == 0, label + ': default-deny fetch')
        check(summary['clean'], label + ': listener/interval/status-timer cleanup')
        check(f('return f.noSecretsInPage();'), label + ': no URL/hash/display-cache secrets')
        check(page.evaluate('location.hash === "" && location.search === ""'), label + ': clean return URL')
        check(not errors, label + ': no browser exceptions')
        check(not any(secret in log for log in logs for secret in ['synthetic_access_DO_NOT_LOG', 'synthetic_refresh_DO_NOT_LOG', 'synthetic_return_code_']), label + ': no logged codes/tokens')

    def load(width=375, setup=''):
        # A fresh document destroys only synthetic session/local storage in this context.
        f('window.__unmountReturn();') if page.url.startswith(SETTINGS) else None
        route_state['coop'] = False
        for candidate in context.pages:
            if candidate != page and not candidate.is_closed():
                candidate.close()
        page.set_viewport_size({'width': width, 'height': 900})
        page.goto(SETTINGS)
        page.evaluate('sessionStorage.clear(); localStorage.clear();')
        page.add_script_tag(path=BUNDLE)
        page.wait_for_function('window.__returnReady === true')
        check(page.evaluate('location.origin === "' + CC + '" && isSecureContext && !!crypto.subtle'), 'exact published secure CC origin and real WebCrypto')
        if setup:
            page.evaluate(setup)
        page.evaluate('window.__mountReturn()')
        page.get_by_text('Nog geen geverifieerde MC-apparaatsessie', exact=True).wait_for()

    def connect():
        before = requests['popup_html']
        with page.expect_popup() as popup_event:
            page.get_by_role('button', name='MC veilig koppelen', exact=True).click()
        popup = popup_event.value
        popup.wait_for_url(AUTHORIZE)
        page.get_by_text('Bevestig je passkey in het aanmeldvenster.', exact=True).wait_for()
        page.wait_for_function('window.__returnFixture.counts.begin === 1')
        check(requests['popup_html'] == before + 1, 'one fulfilled real MC popup')
        check(popup.evaluate('location.origin === "' + MC + '" && window.opener !== null'), 'MC popup origin and real CC opener')
        summary = snapshot()
        check(summary['opens'] == 1 and summary['reservedBeforeBegin'] and summary['popupArgumentsValid'], 'real window.open reserved synchronously before begin')
        check(summary['counts'] == {'begin': 1, 'exchange': 0, 'status': 0, 'session_writes': 0}, 'real begin POST only before completion')
        check(summary['active'] == {'intervals': 1, 'statusTimers': 0, 'messageListeners': 1}, 'real message listener and pending popup timer installed')
        return popup

    def deliver(kind='valid'):
        page.evaluate('(kind) => window.__returnFixture.deliver(kind)', kind)

    def wait_status():
        page.wait_for_function('window.__returnFixture.pendingStatus === true')
        page.get_by_text('Apparaatsessie veilig controleren…', exact=True).wait_for()
        check(snapshot()['counts'] == {'begin': 1, 'exchange': 1, 'status': 1, 'session_writes': 0}, 'held real status GET precedes atomic storage')

    def absent_verified():
        check(page.get_by_text('MC-apparaatsessie geverifieerd', exact=True).count() == 0, 'no falsely verified text')
        check(f('return f.noSession();'), 'no late owner session record')

    for width in [375, 320]:
        load(width, '() => window.__returnFixture.setDisplayCache()')
        popup = connect()
        record(str(width) + 'px: exact secure origin, real WebCrypto, begin once and real reserved popup')
        for kind in ['source', 'origin', 'state', 'requestId', 'type']:
            deliver(kind)
        page.wait_for_timeout(100)
        check(snapshot()['counts']['exchange'] == 0, 'wrong origin/source/state/requestId/type rejected without exchange')
        absent_verified()
        record(str(width) + 'px: forged MessageEvents rejected without exchange or authority')
        # Two synchronous real DOM MessageEvents test the claim-before-await fence.
        page.evaluate('() => { window.__returnFixture.deliver(); window.__returnFixture.deliver(); }')
        page.get_by_text('MC-apparaatsessie geverifieerd', exact=True).wait_for()
        page.wait_for_function('window.__returnFixture.clean()')
        summary = snapshot()
        check(summary['pkceVerified'] and summary['exactHeaders'], 'actual verifier hashes to begin S256 and device-only status header')
        check(f('return f.recordValid();'), 'actual sessionStorage contains entire exact verified bundle plus server owner')
        check(f('return f.displayCacheIsDifferent();'), 'unrelated CC display openId does not block real runtime.session MC owner')
        check(summary['queryCleanup'] == ['cancelQueries', 'clearQueries'], 'real connected handler clears previous-owner Query boundary')
        record(str(width) + 'px: exact popup MessageEvent, one exchange, one status, full actual browser sessionStorage')
        record(str(width) + 'px: real runtime session accepts MC owner independently of CC display-cache openId')
        deliver()
        page.wait_for_timeout(100)
        check(snapshot()['counts'] == {'begin': 1, 'exchange': 1, 'status': 1, 'session_writes': 1}, 'duplicate completion cannot repeat exchange/status/write')
        check(popup.is_closed(), 'success closes exact real popup')
        layout = page.evaluate('''() => {
          const width=document.documentElement.clientWidth;
          return document.documentElement.scrollWidth <= width && document.body.scrollWidth <= width &&
            [...document.querySelectorAll('#root button')].every(el=>{const r=el.getBoundingClientRect();return r.left>=-1&&r.right<=width+1&&r.height>=44;});
        }''')
        check(layout, str(width) + 'px: no horizontal overflow and 44px touch targets')
        cleanup_check(str(width) + 'px success')
        success_counts.append(snapshot()['counts'])
        record(str(width) + 'px: duplicate no second POST, popup/listener/timers cleaned, secret-free URL and no overflow')

    for action in ['cancel', 'logout']:
        load(320, '() => { window.__returnFixture.holdStatus=true; }')
        popup = connect()
        deliver()
        wait_status()
        if action == 'cancel':
            page.get_by_role('button', name='Annuleren', exact=True).click()
        else:
            generation = page.evaluate('window.__returnAuth.getAuthGeneration()')
            check(f('return f.logout();'), 'logout has no fabricated owner before status validation')
            check(page.evaluate('window.__returnAuth.getAuthGeneration()') == generation + 1, 'real Auth logout generation advances')
        page.wait_for_function('window.__returnFixture.active().intervals===0 && window.__returnFixture.active().messageListeners===0')
        f('f.releaseStatus();')
        page.wait_for_function('window.__returnFixture.completedStatus && window.__returnFixture.clean()')
        page.wait_for_timeout(80)
        absent_verified()
        deliver()
        page.wait_for_timeout(80)
        check(snapshot()['counts'] == {'begin': 1, 'exchange': 1, 'status': 1, 'session_writes': 0}, action + ': late status and duplicate do not install owner')
        check(popup.is_closed(), action + ': exact popup closed')
        check(f('return window.__returnRuntime.session().then(()=>false,()=>true);'), action + ': runtime denies absent session')
        cleanup_check(action + ' held status')
        record(action + ': held actual status resolves late; real manager/Auth fences prevent any owner record or verified text')

    load(375, '() => { window.__returnFixture.holdStatus=true; }')
    popup = connect()
    deliver()
    wait_status()
    page.evaluate('window.__unmountReturn()')
    page.get_by_text('Unmounted', exact=True).wait_for()
    f('f.releaseStatus();')
    page.wait_for_function('window.__returnFixture.completedStatus && window.__returnFixture.clean()')
    check(f('return f.noSession();') and snapshot()['counts']['session_writes'] == 0, 'unmounted real component disposes controller and cancels late manager install')
    cleanup_check('unmount held status')
    record('component unmount disposes real controller and clears timers/listener without late installation')

    load(375, '() => { window.__returnFixture.blockedPopup=true; }')
    page.get_by_role('button', name='MC veilig koppelen', exact=True).click()
    page.get_by_role('alert').filter(has_text='Het aanmeldvenster kon niet worden geopend.').wait_for()
    check(snapshot()['counts'] == {'begin': 0, 'exchange': 0, 'status': 0, 'session_writes': 0}, 'blocked external window.open does not begin or fallback')
    cleanup_check('blocked popup')
    record('popup blockage shows explicit retry action with no begin, polling or hidden fallback')

    load()
    popup = connect()
    # A hash in CC is not an accepted return channel; no code/token is placed here.
    page.evaluate('location.hash="fixture-untrusted-return"')
    page.wait_for_timeout(600)
    check(snapshot()['counts']['exchange'] == 0, 'hash-only navigation cannot exchange')
    page.evaluate('history.replaceState(null,"","/settings")')
    popup.close()
    page.get_by_role('alert').filter(has_text='Het aanmeldvenster is gesloten of losgekoppeld.').wait_for()
    check(snapshot()['counts'] == {'begin': 1, 'exchange': 0, 'status': 0, 'session_writes': 0}, 'closed/severed popup fails closed without COOP polling fallback')
    cleanup_check('popup loss/hash')
    record('hash navigation is not a return; real 500ms popup-loss timer fails closed, cleans up and never falls back')

    load()
    route_state['coop'] = True
    with page.expect_popup() as popup_event:
        page.get_by_role('button', name='MC veilig koppelen', exact=True).click()
    popup = popup_event.value
    popup.wait_for_url(AUTHORIZE)
    check(popup.evaluate('window.opener === null'), 'real MC COOP header severs CC opener')
    page.get_by_role('alert').filter(has_text='Het aanmeldvenster is gesloten of losgekoppeld.').wait_for()
    deliver()
    page.wait_for_timeout(100)
    check(snapshot()['counts'] == {'begin': 1, 'exchange': 0, 'status': 0, 'session_writes': 0}, 'real COOP loss has no relaxed sourcecheck or polling fallback')
    absent_verified()
    cleanup_check('real COOP loss')
    record('real synthetic MC COOP header severs opener; exact WindowProxy loss fails closed without exchange or fallback')

    load(375, '() => { window.__returnFixture.exchangeFail=true; }')
    popup = connect()
    deliver()
    page.get_by_role('alert').filter(has_text='De uitwisseling is niet bevestigd.').wait_for()
    deliver()
    page.wait_for_timeout(600)
    check(snapshot()['counts'] == {'begin': 1, 'exchange': 1, 'status': 0, 'session_writes': 0}, 'uncertain exchange no automatic retry or fallback')
    absent_verified()
    cleanup_check('unconfirmed exchange')
    record('uncertain exchange remains unconfirmed, no retry/status/install and exact popup cleanup')

    check(requests['blocked'] == 0, 'all browser HTTP route-fulfilled; no unexpected request even blocked')
    check(requests['external'] == 0, 'zero external HTTP requests')
    check(not errors, 'no page errors')
    record('all browser HTTP is synthetic CC/settings or MC authorize HTML; fetch default-deny; native and biometrics NOT_PASS')
    browser.close()

print(json.dumps({
    'checks': checks, 'count': len(checks), 'widths': [375, 320],
    'external_requests': requests['external'], 'blocked_requests': requests['blocked'],
    'fulfilled_cc_html': requests['cc_html'], 'fulfilled_popup_html': requests['popup_html'],
    'unexpected_fetches': unexpected_fetches, 'page_errors': errors,
    'success_counts': success_counts, 'native_face_id': 'NOT_PASS', 'personal_webauthn': 'NOT_PASS',
}, ensure_ascii=False))
