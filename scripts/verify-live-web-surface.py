#!/usr/bin/env python3
"""Inspect the published Expo UI without executing provider/DB/approval actions.
This checks real release assets and UI only. Blocked API features are NOT live PASS.
All API requests are isolated before the first script executes.
"""
import argparse
import asyncio
import json
from pathlib import Path
from urllib.parse import urlparse
from playwright.async_api import async_playwright

ROUTES = [('/', 'Command'), ('/chat', 'Chat'), ('/agents', 'Team'),
          ('/tower', 'Tower'), ('/docs', 'Docs'), ('/settings', 'Instellingen')]

async def run(base: str, out: Path):
    out.mkdir(parents=True, exist_ok=True)
    results, blocked, errors = [], [], []
    origin = urlparse(base)
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path='/usr/bin/chromium', headless=True,
                                          args=['--no-sandbox'])
        context = await browser.new_context(viewport={'width':390, 'height':844},
                                            is_mobile=True, has_touch=True)
        await context.add_init_script("""localStorage.setItem('higgins_user_name','Integratiecontrole');
          localStorage.setItem('higgins_language','nl');""")
        page = await context.new_page()
        page.on('pageerror', lambda err: errors.append(str(err)))
        async def boundary(route):
            req = route.request
            parsed = urlparse(req.url)
            is_api = '/api/' in parsed.path or '/__system__/' in parsed.path
            is_same = parsed.scheme == origin.scheme and parsed.netloc == origin.netloc
            if is_api or req.method not in ('GET', 'HEAD'):
                blocked.append({'method':req.method, 'origin':parsed.netloc, 'path':parsed.path})
                await route.fulfill(status=503, content_type='application/json',
                                    body=json.dumps({'error':'Isolated read-only UI acceptance check'}))
            elif is_same:
                await route.continue_()
            else:
                blocked.append({'method':req.method, 'origin':parsed.netloc, 'path':parsed.path})
                await route.abort()
        await context.route('**/*', boundary)
        for path, name in ROUTES:
            response = await page.goto(base.rstrip('/') + path, wait_until='domcontentloaded', timeout=90000)
            await page.get_by_role('tab').first.wait_for(timeout=90000)
            await page.wait_for_timeout(1800)
            text = await page.locator('body').inner_text()
            assert 'Website hosting is currently offline' not in text
            rows = []
            for width, height in [(320,568),(390,844),(430,932),(844,390)]:
                await page.set_viewport_size({'width':width,'height':height})
                await page.wait_for_timeout(180)
                overflow = await page.evaluate('document.documentElement.scrollWidth > innerWidth + 2')
                rows.append({'width':width, 'height':height, 'horizontalOverflow':overflow})
            await page.set_viewport_size({'width':390,'height':844})
            route_id = path.strip('/') or 'command'
            await page.screenshot(path=str(out / (route_id + '.png')))
            (out / (route_id + '.txt')).write_text(text+'\n')
            controls = await page.locator('[role="button"],button,[role="tab"]').evaluate_all(
                '(els)=>els.map(e=>({role:e.getAttribute("role")||"button",label:e.getAttribute("aria-label")||e.innerText,disabled:e.getAttribute("aria-disabled")}))')
            results.append({'route':path, 'name':name, 'httpStatus':response.status if response else None,
                            'bodyPresent':len(text)>30, 'viewports':rows, 'controls':controls})
            print(f'{path}: HTTP {response.status if response else None}; {len(controls)} controls; viewports checked', flush=True)
        await context.unroute_all(behavior='ignoreErrors')
        await context.close()
        await browser.close()
    result = {'base':base,'surface':'real published Chromium mobile web; API actions isolated',
              'routes':results,'blockedRequests':blocked,'pageErrors':errors,
              'liveAcceptanceLimits':['No owner/passkey login performed','No chat/provider/DB/approval/notification action executed',
                                      'Blocked API functionality is not a live functional PASS','No physical Safari/iPhone verification']}
    (out/'results.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
    assert not errors, errors
    assert all(r['httpStatus']==200 and r['bodyPresent'] and
               not any(v['horizontalOverflow'] for v in r['viewports']) for r in results), 'Route/layout failure; see results.json'
    print('Published route/UI/layout inspection completed; service acceptance remains separately recorded.',flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--base',default='https://higginsmc-fzaggof9.manus.space')
    parser.add_argument('--out',type=Path,default=Path('/tmp/higgins-live-web-surface'))
    args=parser.parse_args()
    asyncio.run(run(args.base,args.out))
