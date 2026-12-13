"""Real Chromium/ReactDOM/tRPC hooks; every HTTP response is synthetic .invalid data.
No physical Safari/iPhone, MC device issuance, provider, DB or personal acceptance.
"""
import json
import sys
from urllib.parse import parse_qs, unquote, urlsplit
from playwright.sync_api import sync_playwright

ORIGIN = 'https://command-home.invalid'
BUNDLE = sys.argv[1]
WIDTHS = [320, 390, 430]
LANGUAGES = ['nl', 'de', 'en']
MODES = ['full-public', 'source-public', 'private-session', 'public-500', 'malformed', 'weather-unavailable', 'weather-ready']
PUBLIC = 'higgins.dailyBriefing'
PRIVATE = ['higgins.morningBrief', 'higgins.getPendingApprovals']
TOKEN = 'synthetic_browser_session_DO_NOT_LOG'
checks, errors, logs, overflows, effects, scenarios = [], [], [], [], [], []
network = {'documents': 0, 'health': 0, 'public_operations': 0, 'private_operations': 0,
           'rpc_requests': 0, 'blocked': 0, 'external': 0, 'mutations': 0}
state = {'mode': None, 'language': None, 'requests': []}
HTML = '''<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="data:,"><title>Synthetic command home browser</title>
<style>html,body{margin:0;padding:0;background:#0a0c0e;color:#e8edf2;font-family:Arial,sans-serif}
*{box-sizing:border-box}#root{width:100%}</style></head><body><div id="root"></div></body></html>'''


def require(ok, label):
    if not ok:
        raise AssertionError('COMMAND_HOME_BROWSER_FAILED: ' + label)


def record(label):
    checks.append(label)


def full_daily(language):
    return {'weather': {'temperature': 21, 'feelsLike': 20, 'tempMax': 23, 'tempMin': 14,
        'windSpeed': 12, 'humidity': 65, 'uvIndex': 3, 'precipitation': 0.5,
        'description': 'Synthetic weather ' + language, 'icon': '☀️', 'location': 'Synthetic City'},
        'worldNews': ['Synthetic world headline ' + language],
        'techNews': ['Synthetic tech headline ' + language],
        'quote': {'text': 'Synthetic public quote ' + language, 'author': 'Synthetic Author'}}


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/chromium', headless=True,
        args=['--no-sandbox', '--disable-background-networking', '--disable-component-update', '--no-first-run'])
    context = browser.new_context(viewport={'width': 320, 'height': 1000}, service_workers='block')

    def route_request(route):
        request = route.request
        parsed = urlsplit(request.url)
        origin = parsed.scheme + '://' + parsed.netloc
        headers = {'Access-Control-Allow-Origin': ORIGIN, 'Access-Control-Allow-Credentials': 'true'}
        if request.method == 'GET' and request.is_navigation_request() and request.url == ORIGIN + '/':
            network['documents'] += 1
            route.fulfill(status=200, content_type='text/html', body=HTML)
            return
        if origin == ORIGIN and request.method == 'GET' and parsed.path == '/api/proxy-health' and not parsed.query:
            network['health'] += 1
            route.fulfill(status=200, content_type='application/json', headers=headers,
                body=json.dumps({'mcCloudReachable': True, 'circuitBreaker': {'state': 'CLOSED'}}))
            return
        if origin == ORIGIN and request.method == 'GET' and parsed.path.startswith('/api/trpc/'):
            paths = unquote(parsed.path[len('/api/trpc/'):]).split(',')
            params = parse_qs(parsed.query)
            require(params.get('batch') == ['1'] and set(params) <= {'batch', 'input'}, 'real httpBatchLink GET shape')
            inputs = json.loads(params.get('input', ['{}'])[0])
            require(all(path in [PUBLIC] + PRIVATE for path in paths), 'only exact readonly fixture procedures')
            require(not (PUBLIC in paths and any(path in PRIVATE for path in paths)), 'public/private auth-class batch split')
            device = request.headers.get('x-higgins-device-session')
            require('authorization' not in request.headers and 'cookie' not in request.headers, 'no synthetic account authority')
            if any(path in PRIVATE for path in paths):
                require(state['mode'] == 'private-session' and device == TOKEN, 'private wire only valid synthetic device session')
            else:
                require(device is None, 'public batch must not leak private device token')
            network['rpc_requests'] += 1
            state['requests'].append({'paths': paths, 'method': request.method, 'device': device is not None})
            output = []
            status = 200
            for i, path in enumerate(paths):
                data = inputs.get(str(i), {}).get('json')
                require(isinstance(data, dict), 'existing procedure requires input object')
                if path == PUBLIC:
                    network['public_operations'] += 1
                    require(data.get('lang') == state['language'], 'real language query input')
                    require(set(data) <= {'lang', 'location'}, 'daily readonly input fields')
                    require(data.get('location') is None or data.get('location') == 'Synthetic location', 'location is a string, never stored coordinate object')
                    if data.get('location') is not None:
                        require(state['mode'] == 'source-public' and data['location'] == 'Synthetic location', 'actual saved-location rerender')
                    state['requests'][-1]['location'] = data.get('location')
                    value = full_daily(state['language'])
                    if state['mode'] == 'source-public':
                        value = {'weather': None, 'worldNews': None, 'techNews': None, 'quote': value['quote']}
                    if state['mode'] in ['weather-unavailable', 'weather-ready']:
                        ready = state['mode'] == 'weather-ready'
                        if ready:
                            value['weather']['icon'] = 'sunny'
                        else:
                            value['weather'] = None
                        value['worldNews'] = None
                        value['techNews'] = None
                        value['weatherSource'] = {'provider': 'open-meteo', 'status': 'ready' if ready else 'unavailable',
                            'location': 'Bottighofen', 'fetchedAt': '2026-12-13T12:00:00Z' if ready else None,
                            'error': None if ready else 'WEATHER_TIMEOUT'}
                    if state['mode'] == 'malformed':
                        value['weather']['temperature'] = {'malformed': 'MALFORMED_SENTINEL_DO_NOT_RENDER'}
                        value['worldNews'] = [{'bad': 'MALFORMED_SENTINEL_DO_NOT_RENDER'}]
                    if state['mode'] == 'public-500':
                        status = 500
                        output.append({'error': {'json': {'message': 'Synthetic public failure', 'code': -32603,
                            'data': {'code': 'INTERNAL_SERVER_ERROR', 'httpStatus': 500, 'path': PUBLIC}}}})
                        continue
                elif path == PRIVATE[0]:
                    network['private_operations'] += 1
                    require(data.get('language') == state['language'], 'real private language query input')
                    value = {'brief': 'Synthetic personal morning brief ' + state['language'], 'date': 'Synthetic date'}
                else:
                    network['private_operations'] += 1
                    value = [{'id': 'synthetic-approval-001', 'agent': 'Synthetic Private Agent',
                        'action': 'Synthetic private approval wire only', 'time': '2026-12-13T12:00:00Z'}]
                output.append({'result': {'data': {'json': value}}})
            route.fulfill(status=status, content_type='application/json', headers=headers, body=json.dumps(output))
            return
        network['blocked'] += 1
        if origin != ORIGIN:
            network['external'] += 1
        if request.method not in ['GET', 'HEAD', 'OPTIONS']:
            network['mutations'] += 1
        route.abort()

    context.route('**/*', route_request)
    page = context.new_page()
    page.set_default_timeout(3500)
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('console', lambda message: logs.append(message.text))

    def snapshot():
        return page.evaluate('window.__commandHomeFixture.snapshot()')

    def copy(language):
        return page.evaluate('(language) => window.__commandHomeFixture.copy(language)', language)

    def button(label):
        return page.get_by_role('button').filter(has_text=label).first

    def layout(label):
        result = page.evaluate('''() => {
          const width = document.documentElement.clientWidth;
          const bad = [...document.querySelectorAll('#root *')].filter(el => {
            const r=el.getBoundingClientRect();
            return r.width>0 && r.height>0 && (r.left < -1 || r.right > width+1);
          });
          return {width, root: document.documentElement.scrollWidth, body: document.body.scrollWidth,
            offenders: bad.map(el=>({tag:el.tagName,left:el.getBoundingClientRect().left,
              right:el.getBoundingClientRect().right,text:el.textContent.slice(0,90)})).slice(0,5)};
        }''')
        if result['root'] > result['width'] or result['body'] > result['width'] or result['offenders']:
            overflows.append({'scenario': label, **result})
        require(not overflows, label + ': no horizontal overflow in actual RN-web layout')

    for language in LANGUAGES:
        weather_title = {'nl': 'Weer vandaag', 'de': 'Wetter heute', 'en': "Today's Weather"}[language]
        news_title = {'nl': 'Wereldnieuws', 'de': 'Weltnachrichten', 'en': 'World News'}[language]
        tech_title = {'nl': 'AI & Blockchain', 'de': 'KI & Blockchain', 'en': 'AI & Blockchain'}[language]
        for width in WIDTHS:
            for mode in MODES:
                if mode.startswith('weather-') and (language != 'en' or width != 320):
                    continue
                label = language + '/' + str(width) + '/' + mode
                state.update(mode=mode, language=language, requests=[])
                before = dict(network)
                page.set_viewport_size({'width': width, 'height': 1000})
                page.goto(ORIGIN + '/')
                page.add_script_tag(path=BUNDLE)
                page.wait_for_function('window.__commandHomeReady === true')
                require(page.evaluate('location.origin === "' + ORIGIN + '" && isSecureContext'), label + ': HTTPS origin')
                page.evaluate('(mode) => { window.__commandHomeMode = mode; }', mode)
                page.evaluate('''({language,session}) => {
                  window.__commandHomeFixture.configure(language,session,!session,
                    window.__commandHomeMode === 'source-public');
                  window.__mountCommandHome();
                }''', {'language': language, 'session': mode == 'private-session'})
                page.wait_for_function('''() => {
                  const s=window.__commandHomeFixture.snapshot();
                  return s.queries.length >= 3 && s.fetching === 0 &&
                    s.queries.every(q=>q.status === 'success' || q.status === 'error');
                }''')
                page.wait_for_timeout(80)
                c = copy(language)
                page.get_by_text(c['quoteTitle'], exact=True).wait_for()
                body = page.locator('body').inner_text()
                quote = 'Synthetic public quote ' + language
                if mode == 'source-public':
                    require(quote in body, label + ': source quote visible before storage effect')
                    page.evaluate('window.__commandHomeFixture.releaseLocation()')
                    page.wait_for_function('''() => {
                      const s=window.__commandHomeFixture.snapshot();
                      return s.fetching===0 && s.queries.some(q=>
                        JSON.stringify(q.key).includes('Synthetic location') && q.status==='success');
                    }''')
                    body = page.locator('body').inner_text()
                    calls = [r for r in state['requests'] if PUBLIC in r['paths']]
                    require([r.get('location') for r in calls] == [None, 'Synthetic location'], label + ': initial and saved-location real HTTP inputs')
                if mode in ['full-public', 'source-public', 'private-session', 'weather-unavailable', 'weather-ready']:
                    require(quote in body and 'Synthetic Author' in body, label + ': real wire public quote rendered')
                elif mode == 'public-500':
                    require(c['unavailable'] in body and quote not in body, label + ': HTTP500 visible next to persistent quote title')
                    quote_card = page.get_by_text(c['quoteTitle'], exact=True).locator('..').inner_text()
                    require(c['unavailable'] in quote_card, label + ': failed daily fetch leaves quote card and its explicit error visible')
                else:
                    require('MALFORMED_SENTINEL_DO_NOT_RENDER' not in body and '[object Object]' not in body,
                        label + ': malformed fields are never rendered as objects')
                require(weather_title in body and news_title in body and tech_title in body, label + ': permanent translated source sections')
                if mode in ['full-public', 'private-session']:
                    require('21°C' in body and 'Synthetic City' in body, label + ': complete weather fixture')
                elif mode == 'source-public':
                    require(body.count(c['noSource']) >= 3, label + ': exact nullable weather/world/tech MC source shape individually explained')
                elif mode == 'weather-unavailable':
                    require(c['weatherUnavailable'] in body and '21°C' not in body, label + ': weather timeout is explicit; quote retained')
                    require('WEATHER_TIMEOUT' not in body, label + ': internal provider error not rendered as weather')
                elif mode == 'weather-ready':
                    require('21°C' in body and '☀️' in body and 'sunny' not in body, label + ': semantic provider icon rendered as weather symbol')
                record(label + ': daily weather/quote/source/error semantics from actual tRPC data')

                s = snapshot()
                private_queries = [q for q in s['queries'] if any(path in json.dumps(q['key']) for path in ['morningBrief', 'getPendingApprovals'])]
                require(s['realBrowserSessionStorage'] and s['mutations'] == 0, label + ': actual storage and zero mutation effects')
                delta = {key: network[key] - before[key] for key in network}
                require(delta['public_operations'] == (2 if mode == 'source-public' else 1) and delta['health'] == 1, label + ': exact public/health fetch counts')
                if mode == 'private-session':
                    require(delta['private_operations'] == 2 and all(q['status'] == 'success' for q in private_queries), label + ': both real private procedures reached wire')
                    require('Synthetic personal morning brief ' + language in body and 'Synthetic private approval wire only' in body,
                        label + ': existing private fixture data rendered')
                else:
                    require(delta['private_operations'] == 0 and len(private_queries) >= 2 and
                        all(q['status'] == 'error' and q['authError'] for q in private_queries),
                        label + ': real transport classified missing device auth, zero private HTTP')
                    require(c['auth'] in body and 'Synthetic private approval wire only' not in body, label + ': local display name is not authority')
                record(label + ': exact readonly HTTP counts and public/private session separation')

                button(weather_title).click()
                if mode in ['full-public', 'private-session', 'weather-ready']:
                    require('23°/14°' in page.locator('body').inner_text() and '12 km/h' in page.locator('body').inner_text(), label + ': weather expansion uses actual fields')
                button(news_title).click()
                expanded_body = page.locator('body').inner_text()
                if mode in ['full-public', 'private-session']:
                    require('Synthetic world headline ' + language in expanded_body, label + ': news actual wire array')
                elif mode == 'source-public':
                    require(expanded_body.count(c['noSource']) >= 2, label + ': weather and news absence explained')
                button(tech_title).click()
                expanded_body = page.locator('body').inner_text()
                if mode in ['full-public', 'private-session']:
                    require('Synthetic tech headline ' + language in expanded_body, label + ': tech actual wire array')
                elif mode == 'source-public':
                    require(expanded_body.count(c['noSource']) >= 2, label + ': weather and tech absence explained')
                if mode != 'private-session':
                    connect = page.get_by_role('button', name=c['connect'], exact=True)
                    require(connect.count() == 1 and connect.is_enabled(), label + ': actionable real auth CTA')
                    require(connect.bounding_box()['height'] >= 44, label + ': auth CTA touch target')
                    connect.click()
                    require(snapshot()['routes'] == ['/settings'], label + ': real CTA routes to settings only')
                else:
                    require(page.get_by_role('button', name=c['connect'], exact=True).count() == 0, label + ': no spurious auth CTA for valid synthetic session')
                record(label + ': real section interactions and settings navigation without mutation')

                layout(label)
                require(not errors and not snapshot()['effects'], label + ': zero pageerrors/native/provider effects')
                require(snapshot()['storageWrites'] == [], label + ': dashboard does not write personal state')
                require(network['mutations'] == 0 and network['blocked'] == 0, label + ': no unexpected or mutation network')
                page.evaluate('window.__unmountCommandHome()')
                page.get_by_text('Unmounted', exact=True).wait_for()
                page.wait_for_timeout(25)
                require(not errors and not snapshot()['effects'], label + ': safe unmount')
                record(label + ': zero overflow/pageerror/effects and clean unmount')
                scenarios.append({'language': language, 'width': width, 'mode': mode, 'network': delta})
    require(not any(TOKEN in line or 'synthetic_browser_refresh_DO_NOT_LOG' in line for line in logs), 'no token console leakage')
    browser.close()

print(json.dumps({'checks': checks, 'count': len(checks), 'scenarios': len(scenarios),
    'languages': LANGUAGES, 'widths': WIDTHS, 'network': network, 'scenario_results': scenarios,
    'authless_private_http': sum(s['network']['private_operations'] for s in scenarios if s['mode'] != 'private-session'),
    'page_errors': errors, 'overflows': overflows, 'effects': effects,
    'physical_safari_iphone': 'NOT_PASS'}, ensure_ascii=False))
