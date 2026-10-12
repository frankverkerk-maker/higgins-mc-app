#!/usr/bin/env python3
"""Read-only Chromium mobile-web QA. Never sends chats or processes approvals.

Requires Python Playwright and /usr/bin/chromium. This is device emulation,
not physical iPhone/Safari certification. Results and screenshots are saved to
--output. For local Metro, GET API requests are forwarded to the real backend.
"""
import argparse
import asyncio
import json
from pathlib import Path
from playwright.async_api import async_playwright

SIZES = [(320, 568), (375, 667), (390, 844), (430, 932), (768, 1024)]
METRICS = """() => {
 const rect = e => {const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}};
 const visible = e => {const r=e.getBoundingClientRect();const s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none'&&!e.closest('[aria-hidden="true"]')};
 const overflow=[...document.querySelectorAll('#root *')].filter(e=>visible(e)&&getComputedStyle(e).position!=='absolute'&&getComputedStyle(e).position!=='fixed'&&e.getBoundingClientRect().right>innerWidth+2).slice(0,8).map(e=>({text:e.textContent?.slice(0,65),...rect(e)}));
 const tabs=[...document.querySelectorAll('[role="tab"]')].map(e=>({name:e.textContent?.trim(),...rect(e)}));
 const controls=[...document.querySelectorAll('[role="button"],button,textarea,input,[tabindex="0"]:not([role="tab"]):not(a)')].filter(visible).map(e=>({name:e.getAttribute('aria-label')||e.textContent?.slice(0,50)||e.getAttribute('placeholder'),...rect(e)}));
 return {width:innerWidth,height:innerHeight,touch:navigator.maxTouchPoints,documentWidth:document.documentElement.scrollWidth,overflow,tabs,smallControls:controls.filter(e=>e.h<43||e.w<43).slice(0,12),floorCount:[...document.querySelectorAll('[aria-expanded][aria-label]')].filter(visible).length};
}"""

async def run(args):
    output = Path(args.output)
    output.mkdir(parents=True, exist_ok=True)
    results = []
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path='/usr/bin/chromium', headless=True, args=['--no-sandbox'])
        context = await browser.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True,
            device_scale_factor=1, reduced_motion='reduce' if args.reduced_motion else 'no-preference')
        await context.add_init_script("localStorage.setItem('higgins_user_name','Mobile QA');localStorage.setItem('higgins_language','nl');")
        if '127.0.0.1:8081' in args.base:
            async def api_forward(route):
                url = route.request.url.replace('http://127.0.0.1:8081/api/', 'http://127.0.0.1:3000/api/')
                response = await route.fetch(url=url, timeout=65000)
                await route.fulfill(response=response)
            await context.route('**/api/**', api_forward)
        page = await context.new_page()
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        await page.goto(args.base.rstrip('/') + '/tower', wait_until='domcontentloaded', timeout=65000)
        await page.get_by_role('tab', name='Tower', exact=True).wait_for(timeout=65000)
        tab_names = {'tower': 'Tower', 'command': 'Command', 'agents': 'Team Pulse', 'chat': 'Chat'}
        for width, height in SIZES:
            await page.set_viewport_size({'width': width, 'height': height})
            for route in args.routes.split(','):
                path = '/' if route == 'command' else '/' + route
                print(f'Testing {width}×{height} {path}', flush=True)
                await page.get_by_role('tab', name=tab_names[route], exact=True).tap()
                await page.wait_for_timeout(650)
                metrics = await page.evaluate(METRICS)
                metrics.update(route=route, viewport=[width, height])
                if route == 'tower':
                    floors = page.locator('[role="button"][aria-expanded]')
                    if await floors.count() == 11:
                        await floors.first.tap()
                        await page.wait_for_timeout(350)
                        metrics['tapOpen'] = await floors.first.get_attribute('aria-expanded') == 'true'
                        # Scrolling/tapping non-interactive agent text must not collapse the floor.
                        agent = floors.first.locator('..').get_by_text('Nathalie', exact=True).first
                        if await agent.count():
                            await agent.tap()
                            metrics['agentTextTapKeepsOpen'] = await floors.first.get_attribute('aria-expanded') == 'true'
                            if not metrics['agentTextTapKeepsOpen']:
                                await floors.first.tap()
                        await page.screenshot(path=str(output / f'{width}-tower-open.png'))
                        await floors.nth(1).tap()
                        await page.wait_for_timeout(350)
                        metrics['tapSwitch'] = await floors.nth(1).get_attribute('aria-expanded') == 'true' and await floors.first.get_attribute('aria-expanded') == 'false'
                        await floors.nth(1).tap()
                        await page.wait_for_timeout(350)
                        metrics['tapClose'] = await floors.nth(1).get_attribute('aria-expanded') == 'false'
                await page.screenshot(path=str(output / f'{width}-{route}.png'))
                results.append(metrics)
                print(json.dumps(metrics, ensure_ascii=False), flush=True)
        await context.unroute_all(behavior='ignoreErrors')
        await context.close()
        await browser.close()
    report = {'base': args.base, 'emulation': 'Chromium mobile web, touch enabled; not physical Safari/iOS',
              'reducedMotion': args.reduced_motion, 'pageErrors': errors, 'results': results}
    (output / 'results.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(f'QA_RESULTS={output / "results.json"}', flush=True)
    if args.strict:
        failures = [r for r in results if r['documentWidth'] > r['width'] + 2 or
                    (r['route'] == 'tower' and not all(r.get(k) for k in ['tapOpen','tapSwitch','tapClose','agentTextTapKeepsOpen'])) or
                    any(t['w'] < 43 or t['h'] < 43 for t in r['tabs'])]
        if errors or failures:
            raise SystemExit(f'FAILED: {len(failures)} viewport/route cases; {len(errors)} page errors')

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--base', default='http://127.0.0.1:8081')
    parser.add_argument('--output', default='/tmp/higgins-mobile-qa')
    parser.add_argument('--routes', default='tower,command,agents,chat')
    parser.add_argument('--strict', action='store_true')
    parser.add_argument('--reduced-motion', action='store_true')
    asyncio.run(run(parser.parse_args()))
