#!/usr/bin/env python3
"""Real Expo web UI, synthetic isolated cloud only. Never reaches live API/DB/engine.
No JWTs or credentials are used; a local fixture identity only partitions test storage.
This is Chromium mobile-web regression, NOT physical iOS, signing or APNs acceptance.
"""
import asyncio
import json
from pathlib import Path
from urllib.parse import urlparse
from playwright.async_api import async_playwright

OUT = Path('/tmp/higgins-command-client-qa')
BASE = 'http://127.0.0.1:8081'
MC = 'https://higgins-dash-bbdpujw2.manus.space'

async def run():
    OUT.mkdir(parents=True, exist_ok=True)
    posts, gets, blocked_external, errors = [], [], [], []
    completed = False
    mode = 'processing'
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path='/usr/bin/chromium', headless=True, args=['--no-sandbox'])
        context = await browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
        await context.add_init_script("""if (!localStorage.getItem('qa_initialized')) {
          localStorage.setItem('qa_initialized','yes');
          localStorage.setItem('higgins_user_name','Local QA');
          localStorage.setItem('higgins_language','nl');
          localStorage.setItem('manus-runtime-user-info',JSON.stringify({openId:'fixture-owner-a',id:1,name:'Local QA'}));
          sessionStorage.setItem('higgins_mc_device_session_v1',JSON.stringify({origin:'https://higgins-dash-bbdpujw2.manus.space',ownerId:'fixture-owner-a',deviceId:'fixture-device',accessToken:'opaque-noncredential-fixture',accessExpiresAt:Date.now()+3600000}));
        }""")
        page = await context.new_page()
        page.on('pageerror', lambda error: errors.append(str(error)))
        def envelope(value): return json.dumps({'result': {'data': {'json': value}}})
        async def intercept(route):
            nonlocal completed
            req = route.request
            url = req.url
            if url.startswith(MC + '/api/trpc/higgins.chat'):
                body = json.loads(req.post_data)['json']
                assert req.headers.get('x-higgins-device-session') == 'opaque-noncredential-fixture'
                assert 'authorization' not in req.headers
                persisted = await page.evaluate("JSON.parse(localStorage.getItem('@higgins_command_requests_v1') || '[]')")
                assert any(item['requestId'] == body['requestId'] for item in persisted), 'send before durable ID'
                posts.append(body)
                if mode == 'auth':
                    await route.fulfill(status=401, content_type='application/json', body=json.dumps({'error': {'json': {'message': 'UNAUTHORIZED'}}}))
                else:
                    await route.fulfill(content_type='application/json', body=envelope({'reply':'Fixture: opdracht ontvangen', 'status':'processing','delegation':{'taskId':'cc_fixture_browser','agent':'Higgins'}}))
                return
            if url.startswith(MC + '/api/trpc/higgins.getTaskStatus'):
                gets.append(url)
                value = {'taskId':'cc_fixture_browser','status':'completed' if completed else 'processing', 'agentStatus':'stopped' if completed else 'running', 'lastMessage':'Fixture eindresultaat' if completed else None,'higginsResponse':'Fixture eindresultaat' if completed else None}
                await route.fulfill(content_type='application/json', body=envelope(value))
                return
            parsed = urlparse(url)
            if parsed.hostname in ('127.0.0.1', 'localhost'):
                if '/api/' in parsed.path:
                    if parsed.path.endswith('/proxy-health'):
                        await route.fulfill(content_type='application/json', body=json.dumps({'mcCloudReachable':True}))
                    else:
                        await route.fulfill(status=503, content_type='application/json', body=json.dumps({'error':'isolated local QA'}))
                else:
                    await route.continue_()
                return
            blocked_external.append(parsed.hostname)
            await route.abort()
        await context.route('**/*', intercept)
        await page.goto(BASE + '/chat', wait_until='domcontentloaded', timeout=90000)
        await page.get_by_role('tab', name='Chat', exact=True).wait_for(timeout=90000)
        print('Local chat loaded; all external traffic isolated', flush=True)
        entry = page.locator('textarea').first
        await entry.fill('Fixture contractcontrole')
        await page.get_by_role('button', name='Verstuur', exact=True).tap()
        await page.get_by_text('Fixture: opdracht ontvangen', exact=True).wait_for(timeout=15000)
        await page.get_by_text('Ontvangen door MC; verwerking loopt. Nog niet voltooid.', exact=True).wait_for()
        print('Durable send and receipt verified', flush=True)
        assert len(posts) == 1
        await page.reload(wait_until='domcontentloaded')
        await page.get_by_text('Fixture: opdracht ontvangen', exact=True).wait_for(timeout=30000)
        assert len(posts) == 1, 'relaunch resubmitted accepted chat'
        completed = True
        await page.get_by_text('Fixture eindresultaat', exact=True).wait_for(timeout=15000)
        print('COMPLETE_DOM=' + await page.locator('body').inner_text(), flush=True)
        print('COMPLETE_RECORDS=' + await page.evaluate("JSON.stringify(JSON.parse(localStorage.getItem('@higgins_command_requests_v1') || '[]').map(x => ({requestId:x.requestId,state:x.state})))"), flush=True)
        await page.get_by_text('Voltooid.', exact=True).wait_for()
        assert len(posts) == 1 and gets
        assert await page.get_by_text('Fixture eindresultaat', exact=True).count() == 1
        await page.screenshot(path=str(OUT / '390-completed.png'))
        # Owner switch must clear history before any further message is sent.
        await page.evaluate("""() => {
          localStorage.setItem('manus-runtime-user-info', JSON.stringify({openId:'fixture-owner-b',id:2,name:'QA B'}));
          const session = JSON.parse(sessionStorage.getItem('higgins_mc_device_session_v1'));
          session.ownerId = 'fixture-owner-b'; sessionStorage.setItem('higgins_mc_device_session_v1', JSON.stringify(session));
        }""")
        await page.wait_for_timeout(6000)
        assert await page.get_by_text('Fixture eindresultaat', exact=True).count() == 0
        mode = 'auth'
        await entry.fill('Fixture tweede eigenaar')
        await page.get_by_role('button', name='Verstuur', exact=True).tap()
        try:
            await page.get_by_text('Status onbekend; cloudwerk kan nog doorlopen. Herverbinden gebruikt dezelfde aanvraag. Aanmelden bij MC vereist; geen geldige eigenaarsessie.', exact=True).wait_for(timeout=10000)
        except Exception:
            await page.screenshot(path=str(OUT / 'auth-failure-debug.png'))
            print('DOM_DEBUG=' + await page.locator('body').inner_text(), flush=True)
            print('POST_DEBUG=' + json.dumps(posts), flush=True)
            raise
        assert len(posts) == 2
        assert not any(turn['content'] == 'Fixture eindresultaat' for turn in posts[-1].get('history', []))
        for width, height in [(320,568),(390,844),(430,932),(844,390)]:
            await page.set_viewport_size({'width':width,'height':height})
            await page.wait_for_timeout(150)
            assert await page.evaluate('document.documentElement.scrollWidth <= innerWidth + 2'), f'overflow {width}'
        await page.screenshot(path=str(OUT / '844-auth-error.png'))
        assert not errors, errors
        await context.unroute_all(behavior='ignoreErrors')
        await context.close()
        await browser.close()
    result = {'surface':'Chromium mobile web only', 'realExternalRequests':0, 'posts':len(posts),'statusQueries':len(gets), 'blockedExternalHosts':sorted(set(blocked_external)), 'pageErrors':errors,
      'passed':['durable-before-send','acceptance-not-completion','relaunch-only-polls','result-updates-once','owner-switch-clears-history','auth-failure-visible','no-cross-owner-context','four-viewports-no-overflow']}
    (OUT/'results.json').write_text(json.dumps(result, indent=2)+'\n')
    print(json.dumps(result, indent=2))

if __name__ == '__main__':
    asyncio.run(run())
