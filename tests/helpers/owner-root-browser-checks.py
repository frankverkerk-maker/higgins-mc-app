import json, sys
from urllib.parse import urlsplit, unquote
from playwright.sync_api import sync_playwright
ORIGIN='https://owner-root.invalid'
MC='https://higgins-dash-bbdpujw2.manus.space'
HTML='<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><style>body{margin:0;background:#0a0c0e;color:white}#root{width:100%}</style></head><body><div id="root"></div></body></html>'
summary={'failures':[], 'page_errors':[], 'external':0, 'mutations':0, 'boot_rejection':False, 'owner_changes':0, 'overflow':0}
scopes=['cc:command:delegate','cc:contact:create','cc:approval:read','cc:agent:command','cc:document:upload']
state={'owner':'A','delay_B':False,'held':[]}
def require(condition, text):
    if not condition: raise AssertionError(text)
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox','--disable-background-networking','--disable-component-update','--no-first-run'])
    context=browser.new_context(viewport={'width':320,'height':1100},service_workers='block')
    def route_request(route):
        req=route.request; u=urlsplit(req.url); origin=u.scheme+'://'+u.netloc
        headers={'Access-Control-Allow-Origin':ORIGIN}
        if req.is_navigation_request() and req.url==ORIGIN+'/': route.fulfill(status=200,content_type='text/html',body=HTML); return
        if req.method!='GET': summary['mutations']+=1; route.abort(); return
        if origin==MC and u.path=='/api/device/status':
            token=req.headers.get('x-higgins-device-session',''); label=token.removeprefix('synthetic-access-')
            require(label in ['A','B'],'synthetic status token only')
            route.fulfill(status=200,headers=headers,content_type='application/json',body=json.dumps({'paired':True,'ownerId':'synthetic-owner-'+label,'deviceId':'synthetic-device-'+label,'scopes':scopes,'authenticatedAt':int(__import__('time').time()*1000)})); return
        if origin==ORIGIN and u.path=='/api/proxy-health': route.fulfill(status=200,content_type='application/json',body=json.dumps({'mcCloudReachable':True,'circuitBreaker':{'state':'CLOSED'}})); return
        if origin==ORIGIN and u.path.startswith('/api/trpc/'):
            paths=unquote(u.path[len('/api/trpc/'):]).split(','); output=[]
            token=req.headers.get('x-higgins-device-session',''); label=token.removeprefix('synthetic-access-')
            for name in paths:
                if name=='higgins.dailyBriefing': value={'weather':None,'worldNews':None,'techNews':None,'quote':{'text':'Independent synthetic quote'}}
                elif name=='higgins.morningBrief': require(label in ['A','B'],'private fixture needs current session'); value={'brief':'PRIVATE_BRIEF_'+label}
                elif name=='higgins.getPendingApprovals': require(label in ['A','B'],'private fixture needs current session'); value=[{'id':'synthetic-approval-'+label,'agent':'Synthetic Agent','action':'PRIVATE_APPROVAL_'+label,'time':'2026-12-13'}]
                else: raise AssertionError('unexpected RPC '+name)
                output.append({'result':{'data':{'json':value}}})
            if state['delay_B'] and label=='B': state['held'].append((route,output)); return
            route.fulfill(status=200,content_type='application/json',body=json.dumps(output)); return
        summary['external']+=1; route.abort()
    context.route('**/*',route_request)
    page=context.new_page(); page.on('pageerror',lambda e:summary['page_errors'].append(str(e)))
    page.goto(ORIGIN+'/'); page.add_script_tag(path=sys.argv[1]); page.wait_for_function('window.__ownerRootReady')
    page.evaluate('window.__ownerRoot.configure(true);window.__ownerRoot.mountRoot()')
    page.wait_for_selector('[data-root-route="onboarding"]',timeout=5000); summary['boot_rejection']=True
    page.evaluate('window.__ownerRoot.unmount()'); page.wait_for_timeout(50)
    page.evaluate('window.__ownerRoot.configure(false)'); page.evaluate('window.__ownerRoot.install("A")')
    page.evaluate('window.__ownerRoot.mountHome()'); page.wait_for_function('document.body.innerText.includes("PRIVATE_APPROVAL_A")')
    require('PRIVATE_BRIEF_A' in page.inner_text('body'),'A private query observed')
    state['delay_B']=True
    page.evaluate('window.__ownerRoot.install("B")'); page.wait_for_function('!document.body.innerText.includes("PRIVATE_APPROVAL_A")&&!document.body.innerText.includes("PRIVATE_BRIEF_A")'); summary['owner_changes']+=1
    require('PRIVATE_APPROVAL_B' not in page.inner_text('body'),'B request held while A observer removed')
    page.wait_for_timeout(200)
    held=state['held'][:]; state['held']=[]; state['delay_B']=False
    require(bool(held),'B private requests reached real transport')
    for route,output in held: route.fulfill(status=200,content_type='application/json',body=json.dumps(output))
    page.wait_for_function('document.body.innerText.includes("PRIVATE_APPROVAL_B")')
    page.evaluate('window.__ownerRoot.install("A")'); page.wait_for_function('document.body.innerText.includes("PRIVATE_APPROVAL_A")&&!document.body.innerText.includes("PRIVATE_APPROVAL_B")'); summary['owner_changes']+=1
    page.evaluate('window.__ownerRoot.invalidate()'); page.wait_for_function('document.body.innerText.includes("PRIVATE_APPROVAL_A")'); summary['owner_changes']+=1
    page.evaluate('window.__ownerRoot.unlink()'); page.wait_for_function('!document.body.innerText.includes("PRIVATE_APPROVAL_A")&&!document.body.innerText.includes("PRIVATE_BRIEF_A")'); summary['owner_changes']+=1
    page.wait_for_function('document.body.innerText.includes("Independent synthetic quote")')
    require('Independent synthetic quote' in page.inner_text('body'),'public quote independent after unlink')
    summary['overflow']=page.evaluate('Math.max(document.documentElement.scrollWidth,document.body.scrollWidth)>innerWidth+1?1:0')
    require(not summary['page_errors'],'no page errors '+str(summary['page_errors']))
    page.close();context.close();browser.close()
print(json.dumps(summary))
