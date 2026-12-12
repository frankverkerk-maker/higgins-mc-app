#!/usr/bin/env python3
"""Real Expo UI, synthetic API/identity fixtures, zero live service execution.
Chromium touch emulation is not physical iPhone/Safari certification.
All API traffic, unexpected hosts and non-GET static requests are intercepted
before the first page load. No DB, provider, push, upload or approval is executed.
"""
import argparse
import asyncio
import json
import re
from pathlib import Path
from urllib.parse import urlparse
from playwright.async_api import async_playwright

SIZES = [(320,568),(375,667),(390,844),(430,932),(768,1024)]
METRICS = """() => {
 const rect=e=>{const r=e.getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height}};
 const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth&&s.visibility!=='hidden'&&s.display!=='none'&&!e.closest('[aria-hidden="true"]')};
 const overflow=[...document.querySelectorAll('#root *')].filter(e=>visible(e)&&!['absolute','fixed'].includes(getComputedStyle(e).position)&&e.getBoundingClientRect().right>innerWidth+2).slice(0,8).map(e=>({text:e.textContent?.slice(0,65),...rect(e)}));
 const tabs=[...document.querySelectorAll('[role="tab"]')].map(e=>({name:e.textContent?.trim(),...rect(e)}));
 const controls=[...document.querySelectorAll('[role="button"],button,textarea,input,[tabindex="0"]:not([role="tab"]):not(a)')].filter(visible).map(e=>({name:e.getAttribute('aria-label')||e.textContent?.slice(0,50)||e.getAttribute('placeholder'),...rect(e)}));
 return{width:innerWidth,height:innerHeight,touch:navigator.maxTouchPoints,documentWidth:document.documentElement.scrollWidth,overflow,tabs,smallControls:controls.filter(e=>e.h<43||e.w<43).slice(0,20)};
}"""

async def run(args):
    output=Path(args.output); output.mkdir(parents=True,exist_ok=True)
    results=[]; blocked=[]; errors=[]
    host=urlparse(args.base).netloc
    async with async_playwright() as p:
        browser=await p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
        context=await browser.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True,
            device_scale_factor=1,reduced_motion='reduce' if args.reduced_motion else 'no-preference',service_workers='block')
        await context.add_init_script("""localStorage.setItem('higgins_user_name','Mobile QA');
          localStorage.setItem('higgins_language','nl');localStorage.setItem('higgins_edition','internal');
          localStorage.setItem('manus-runtime-user-info',JSON.stringify({openId:'fixture-owner-a',id:1,name:'Mobile QA'}));
          sessionStorage.setItem('higgins_mc_device_session_v1',JSON.stringify({origin:'https://higgins-dash-bbdpujw2.manus.space',ownerId:'fixture-owner-a',deviceId:'fixture-device',accessToken:'opaque-noncredential-fixture',accessExpiresAt:Date.now()+3600000}));""")
        async def boundary(route):
            req=route.request; u=urlparse(req.url)
            if '/api/' in u.path or '/__system__/' in u.path:
                blocked.append({'method':req.method,'host':u.netloc,'path':u.path})
                if u.path=='/api/app/team-feed' and req.method=='GET':
                    feed={'edition':'internal','source':'live','fetchedAt':'NOW','count':3,'agents':[
                        {'name':'Higgins','role':'Chief of Staff','department':'Executive Office','departmentId':'executive','status':'standby'},
                        {'name':'Nathalie','role':'Office Manager','department':'Executive Office','departmentId':'executive','status':'standby'},
                        {'name':'Elena Vasquez','role':'JLC specialist','department':'Justitia Legal Council','departmentId':'jlc','status':'standby'}]}
                    # Synthetic source time, never a live feed or identity.
                    import datetime
                    feed['fetchedAt']=datetime.datetime.now(datetime.timezone.utc).isoformat()
                    await route.fulfill(content_type='application/json',body=json.dumps(feed))
                elif u.path.endswith('/proxy-health'):
                    await route.fulfill(content_type='application/json',body=json.dumps({'mcCloudReachable':True,'circuitBreaker':{'state':'CLOSED'}}))
                else:
                    await route.fulfill(status=503,content_type='application/json',body=json.dumps({'error':'Isolated fixture; no external action'}))
            elif u.netloc==host and req.method in ('GET','HEAD'):
                await route.continue_()
            else:
                blocked.append({'method':req.method,'host':u.netloc,'path':u.path})
                await route.abort()
        await context.route('**/*',boundary)
        page=await context.new_page(); page.on('pageerror',lambda e:errors.append(str(e)))
        for width,height in SIZES:
            await page.set_viewport_size({'width':width,'height':height})
            for route_name in args.routes.split(','):
                path='/' if route_name=='command' else '/'+route_name
                print(f'Testing {width}x{height} {path}',flush=True)
                await page.goto(args.base.rstrip('/')+path,wait_until='domcontentloaded',timeout=65000)
                await page.get_by_role('tab').first.wait_for(timeout=65000)
                await page.wait_for_timeout(900)
                metrics=await page.evaluate(METRICS); metrics.update(route=route_name,viewport=[width,height])
                if route_name=='tower':
                    floors=page.locator('[role="button"][aria-expanded]')
                    metrics['floorCount']=await floors.count()
                    metrics['motionPreferenceMatches']=await page.evaluate('matchMedia("(prefers-reduced-motion: reduce)").matches')==args.reduced_motion
                    if await floors.count()>=2:
                        await floors.first.tap(); await page.wait_for_timeout(300)
                        metrics['tapOpen']=await floors.first.get_attribute('aria-expanded')=='true'
                        agent=floors.first.locator('..').get_by_text('Nathalie',exact=True).first
                        if await agent.count():
                            await agent.tap(); metrics['agentTextTapKeepsOpen']=await floors.first.get_attribute('aria-expanded')=='true'
                        else:
                            metrics['agentTextTapKeepsOpen']=False
                        await page.screenshot(path=str(output/f'{width}-tower-open.png'))
                        touch=await context.new_cdp_session(page)
                        y=min(height-180,360)
                        await touch.send('Input.dispatchTouchEvent',{'type':'touchStart','touchPoints':[{'x':width//2,'y':y}]})
                        for delta in [20,40,60,80]:
                            await touch.send('Input.dispatchTouchEvent',{'type':'touchMove','touchPoints':[{'x':width//2,'y':y-delta}]})
                            await page.wait_for_timeout(35)
                        await touch.send('Input.dispatchTouchEvent',{'type':'touchEnd','touchPoints':[]})
                        await touch.detach()
                        metrics['swipeKeepsOpen']=await floors.first.get_attribute('aria-expanded')=='true'
                        await floors.nth(1).tap(); await page.wait_for_timeout(300)
                        metrics['tapSwitch']=await floors.nth(1).get_attribute('aria-expanded')=='true' and await floors.first.get_attribute('aria-expanded')=='false'
                        await floors.nth(1).tap(); await page.wait_for_timeout(300)
                        metrics['tapClose']=await floors.nth(1).get_attribute('aria-expanded')=='false'
                        await floors.first.tap(); await page.wait_for_timeout(200)
                        before=sum(r['method']=='POST' for r in blocked)
                        await page.get_by_role('button',name=re.compile('Bespreek met Higgins')).first.tap()
                        await page.locator('textarea').first.wait_for(timeout=15000)
                        await page.wait_for_timeout(250)
                        metrics['higginsPrefillOnly']='Executive Office' in await page.locator('textarea').first.input_value() and sum(r['method']=='POST' for r in blocked)==before
                        await page.screenshot(path=str(output/f'{width}-tower-prefill-chat.png'))
                        await page.goto(args.base.rstrip('/')+'/tower',wait_until='domcontentloaded',timeout=65000)
                        await page.get_by_role('tab').first.wait_for(timeout=65000)
                        await page.wait_for_timeout(350)
                await page.screenshot(path=str(output/f'{width}-{route_name}.png'))
                results.append(metrics); print(json.dumps(metrics,ensure_ascii=False),flush=True)
        await context.unroute_all(behavior='ignoreErrors'); await context.close(); await browser.close()
    report={'base':args.base,'emulation':'Chromium touch; synthetic API/identity only; not physical iOS',
      'reducedMotion':args.reduced_motion,'realServiceRequests':0,'blockedRequests':blocked,'pageErrors':errors,'results':results}
    (output/'results.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
    print(f'QA_RESULTS={output/"results.json"}',flush=True)
    if args.strict:
        failures=[r for r in results if r['documentWidth']>r['width']+2 or r['overflow'] or r['smallControls'] or
          (r['route']=='tower' and (r.get('floorCount')!=11 or not all(r.get(k) for k in ['tapOpen','tapSwitch','tapClose','agentTextTapKeepsOpen','swipeKeepsOpen','higginsPrefillOnly','motionPreferenceMatches']))) or
          any(t['w']<43 or t['h']<43 for t in r['tabs'])]
        if errors or failures: raise SystemExit(f'FAILED: {len(failures)} viewport/route cases; {len(errors)} page errors')

if __name__=='__main__':
    parser=argparse.ArgumentParser(); parser.add_argument('--base',default='http://127.0.0.1:8081')
    parser.add_argument('--output',default='/tmp/higgins-mobile-qa'); parser.add_argument('--routes',default='tower,command,agents,chat,docs,settings')
    parser.add_argument('--strict',action='store_true'); parser.add_argument('--reduced-motion',action='store_true')
    asyncio.run(run(parser.parse_args()))
