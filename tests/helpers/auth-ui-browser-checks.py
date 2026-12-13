import json, sys
from playwright.sync_api import sync_playwright

bundle = sys.argv[1]
checks = []
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/chromium', headless=True, args=['--no-sandbox', '--disable-background-networking'])
    context = browser.new_context(viewport={'width': 375, 'height': 900})
    network = []
    context.route('**/*', lambda route: (network.append('blocked'), route.abort()))
    page = context.new_page()
    page.set_default_timeout(6000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    logs = []
    page.on('console', lambda message: logs.append(message.text))
    def load(screen='settings', setup=''):
        page.goto('about:blank')
        page.set_content('<html><body><div id="root"></div></body></html>')
        page.add_script_tag(path=bundle)
        page.wait_for_function('window.__ready === true')
        page.evaluate('''() => {
          const f=window.__authFixture;
          f.values.set('higgins_language','nl');
          f.values.set('higgins_user_name','Local Fixture');
        }''')
        if setup: page.evaluate(setup)
        page.evaluate('(screen) => window.__mount(screen)', screen)
        page.wait_for_timeout(180)
    def record(name):
        checks.append(name)
    def click_text(text, exact=True): page.get_by_text(text, exact=exact).click()
    def logout_dialog():
        page.get_by_role('button', name='Uitloggen', exact=True).click()
        page.get_by_text('Lokaal uitloggen?', exact=True).wait_for()
    def confirm_logout():
        page.get_by_role('alert').filter(has_text='Lokaal uitloggen?').get_by_role('button', name='Uitloggen', exact=True).click()

    load()
    body=page.locator('body').inner_text()
    assert 'Local Fixture' in body and 'Lokaal' in body, {'body':body,'errors':errors}
    assert 'Admin' not in body and 'admin@carpediem.com' not in body and 'Online' not in body
    assert 'Niet getest' in body and 'Persoonlijke MC-aanmelding' in body and 'Nog geen geverifieerde MC-apparaatsessie' in body
    logout_dialog()
    click_text('Annuleren')
    assert not page.evaluate('window.__authFixture.events.some(e => ["remove","clearOwner","clearQueries"].includes(e[0]) || (e[0]==="api" && e[1]==="/api/auth/logout"))')
    record('web logout cancel has no removal/auth effects; no fictitious Admin/Online')
    page.get_by_role('button', name='Open web Command Center', exact=True).click()
    assert page.evaluate('window.__authFixture.events.some(e=>e[0]==="openURL" && e[1]==="https://higginsmc-fzaggof9.manus.space/settings")')
    assert not page.evaluate('window.__authFixture.events.some(e=>e[0]==="api" && e[1].includes("/device/return"))')
    record('preview offers fixed published CC entry without issuer call or authority fabrication')
    page.evaluate('''() => {
      const now=Date.now();
      window.sessionStorage.setItem('higgins_mc_device_session_v1',JSON.stringify({
        origin:'https://higgins-dash-bbdpujw2.manus.space',ownerId:'owner-fixture-A',deviceId:'device-fixture-A',
        paired:true,authenticatedAt:now,
        accessToken:'opaque-fixture-only',refreshToken:'opaque-refresh-fixture-only',
        accessExpiresAt:now+300000,refreshExpiresAt:now+3600000,
        scopes:['cc:command:delegate','cc:contact:create','cc:approval:read','cc:agent:command','cc:document:upload']
      }));
    }''')
    logout_dialog()
    confirm_logout()
    page.wait_for_timeout(200)
    assert page.evaluate('window.__authFixture.routes.includes("/onboarding")'), {'body':page.locator('body').inner_text(),'events':page.evaluate('window.__authFixture.events')}
    events=page.evaluate('window.__authFixture.events')
    assert ['clearOwner','owner-fixture-A'] in events
    assert ['remove','higgins_chat_history_v3:owner-fixture-A'] in events
    assert ['remove','higgins_docs_library_v1:owner-fixture-A'] in events
    assert ['remove','higgins_docs_hidden_v1:owner-fixture-A'] in events
    assert not any(e[0]=='remove' and e[1] in ['higgins_chat_history_v2','higgins_docs_library','@higgins_offline_queue'] for e in events)
    assert ['api','/api/auth/logout','POST'] in events
    assert page.evaluate('window.sessionStorage.getItem("higgins_mc_device_session_v1")') is None
    record('web logout confirm invokes existing app logout and active-owner cleanup only')

    load(setup='''() => { window.__authFixture.user={id:7,openId:'fixture-verified',name:'Verified Fixture',email:'verified@example.invalid',loginMethod:'fixture',lastSignedIn:'2026-12-12T00:00:00Z'}; }''')
    page.get_by_text('Verified Fixture', exact=True).wait_for()
    assert 'Appaccount' in page.locator('body').inner_text()
    record('settings renders server-returned account rather than hardcoded identity')

    load(setup='''() => { window.__authFixture.logoutFail=true; }''')
    logout_dialog(); confirm_logout()
    page.get_by_text('Lokale toegang verwijderd.', exact=False).wait_for()
    assert not page.evaluate('window.__authFixture.routes.includes("/onboarding")')
    record('failed server-cookie logout is not presented as complete')

    load(setup='''() => { window.__authFixture.speech=() => new Promise(resolve => window.__resolveSpeech=resolve); }''')
    click_text('Higgins')
    page.wait_for_function('window.__authFixture.events.some(e=>e[0]==="speak")')
    page.evaluate('window.__unmountScreen()')
    page.get_by_text('Unmounted', exact=True).wait_for()
    page.wait_for_timeout(30)
    page.evaluate('window.__resolveSpeech({success:true,audioBase64:"AA=="})')
    page.wait_for_timeout(50)
    assert page.evaluate('window.__authFixture.plays')==0
    record('pending preview cannot start playback after unmount')

    load(setup='''() => { const f=window.__authFixture; f.picker={canceled:false,assets:[{uri:'blob:fixture',name:'fixture.wav',mimeType:'audio/wav',size:3,file:{size:3,arrayBuffer:async()=>new Uint8Array([0,1,2]).buffer}}]}; }''')
    page.get_by_placeholder('Mijn Stem').fill('Fixture Voice')
    page.get_by_text('Audio Sample Uploaden',exact=False).click() if page.get_by_text('Audio Sample Uploaden',exact=False).count() else page.get_by_role('button').filter(has_text='Upload').last.click()
    page.wait_for_function('window.__authFixture.events.some(e=>e[0]==="clone")')
    page.get_by_text('Stem opgeslagen;',exact=False).wait_for()
    clone=page.evaluate('window.__authFixture.events.find(e=>e[0]==="clone")[1]')
    assert clone['audioBase64']=='AAEC' and clone['mimeType']=='audio/wav'
    assert page.evaluate('window.__authFixture.nativeReads')==0
    assert 'Actief' not in page.locator('body').inner_text()
    record('clone web File uses helper, not legacy filesystem; stored is not active')

    load(setup='''() => { const f=window.__authFixture; f.picker={canceled:false,assets:[{uri:'blob:fixture',mimeType:'audio/wav',size:3,file:{arrayBuffer:async()=>new Uint8Array([0,1,2]).buffer}}]}; f.clone=async()=>({success:false,status:'sample_stored',voiceId:'must-not-save'}); }''')
    page.get_by_role('button').filter(has_text='Upload').last.click()
    page.get_by_text('Sample opgeslagen;',exact=False).wait_for()
    assert not page.evaluate('Array.from(window.__authFixture.values.values()).includes("must-not-save")')
    record('sample_stored / success:false cannot create an active/saved clone ID')

    load(setup='''() => { const f=window.__authFixture; f.picker={canceled:false,assets:[{uri:'blob:fixture',mimeType:'audio/wav',size:3,file:{arrayBuffer:async()=>new Uint8Array([0,1,2]).buffer}}]}; f.clone=()=>new Promise(resolve=>window.__resolveClone=resolve); }''')
    page.get_by_role('button').filter(has_text='Upload').last.click()
    page.wait_for_function('window.__authFixture.events.some(e=>e[0]==="clone")')
    page.evaluate('window.__auth.invalidateAuthState()')
    page.evaluate('window.__resolveClone({success:true,voiceId:"late-must-not-save"})')
    page.wait_for_timeout(50)
    assert not page.evaluate('Array.from(window.__authFixture.values.values()).includes("late-must-not-save")')
    record('late clone result after auth invalidation does not restore personal data')

    load('onboarding', '() => { window.__authFixture.failRead=true; }')
    assert page.get_by_role('textbox').count(), {'body':page.locator('body').inner_text(),'errors':errors}
    assert page.get_by_text('Alleen een lokale weergavenaam.',exact=False).count()==1
    page.get_by_role('textbox').fill('  Unicode Fixture  ')
    page.get_by_role('button',name='Start',exact=False).click()
    page.get_by_text('Welkom bij, Unicode Fixture.',exact=False).wait_for()
    assert page.evaluate('window.__authFixture.values.get("higgins_user_name")')=='Unicode Fixture'
    page.evaluate('window.__unmountScreen()')
    page.wait_for_timeout(2300)
    assert not page.evaluate('window.__authFixture.routes.includes("/(tabs)")')
    record('language-read rejection stays usable; onboarding trims and clears redirect timer')

    load('onboarding', '() => { window.__authFixture.failWrite=true; }')
    page.get_by_role('textbox').fill('Fixture')
    page.get_by_role('button',name='Start',exact=False).click()
    page.get_by_text('Opslaan mislukt.',exact=False).wait_for()
    assert not page.evaluate('window.__authFixture.routes.length')
    record('onboarding write failure stays visible and does not redirect')

    load('callback', '''() => { window.__authFixture.params={sessionToken:'opaque-fixture-secret-DO-NOT-LOG',user:'malformed',error:'opaque-fixture-secret-DO-NOT-LOG'}; }''')
    page.get_by_text('De aanmelddienst meldde een fout.',exact=False).wait_for()
    assert not page.evaluate('window.__authFixture.events.some(e=>e[0]==="api")')
    assert 'opaque-fixture-secret-DO-NOT-LOG' not in page.locator('body').inner_text()
    record('OAuth error wins over query token; no exchange or query-user authentication')
    load('callback', '''() => { window.__authFixture.params={code:'opaque-fixture-code',state:'redirect-uri-is-not-a-nonce'}; }''')
    page.get_by_text('Deze terugkeer is niet aan een bewezen',exact=False).wait_for()
    assert not page.evaluate('window.__authFixture.events.some(e=>e[0]==="api")')
    record('missing original one-time transaction binding fails closed without exchange')

    assert not network, network
    assert not errors, errors
    assert not any('opaque-fixture-secret-DO-NOT-LOG' in log for log in logs), logs
    browser.close()
print(json.dumps({'checks': checks, 'count':len(checks), 'network_attempts':len(network),'page_errors':errors},ensure_ascii=False))
