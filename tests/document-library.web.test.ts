import { describe, expect, it } from "vitest";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The real screens, library, picked-file helper and React effects run in Chromium.
// Only native host adapters, storage, session, router and mutation boundary are fixtures.
// about:blank + inline bundle: no HTTP listener or live application is started.
const adapters = `
import React from 'react';
export const f={values:new Map(),owner:'owner-a',language:'nl',epoch:0,listeners:new Set(),params:{},routes:[],uploads:[],picker:null,picks:0,nativeReads:0,failWrite:false,failRead:false};
window.__docsFixture=f;
export const Platform={OS:'web'};
export const StyleSheet={create:x=>x};
function flat(value){ if(Array.isArray(value))return Object.assign({},...value.map(flat));if(!value||typeof value==='function')return {};const copy={...value};for(const key of ['fontFamily','shadowOffset','shadowColor','shadowOpacity','shadowRadius','elevation'])delete copy[key];return copy; }
export const View=({children,style,accessibilityRole})=><div style={flat(style)} role={accessibilityRole}>{children}</div>;
export const Text=({children,style,accessibilityRole})=><span style={flat(style)} role={accessibilityRole}>{children}</span>;
export const ScrollView=View, ScreenContainer=View, AppBackground=View;
export const Pressable=({children,onPress,disabled,style,accessibilityLabel,accessibilityRole})=><button disabled={disabled} onClick={onPress} aria-label={accessibilityLabel} role={accessibilityRole} style={flat(style)}>{children}</button>;
export const TextInput=({value,onChangeText,placeholder,accessibilityLabel,style})=><input value={value} onChange={e=>onChangeText(e.target.value)} placeholder={placeholder} aria-label={accessibilityLabel} style={flat(style)}/>;
export const FlatList=({data,renderItem,ListEmptyComponent,contentContainerStyle})=><div style={flat(contentContainerStyle)}>{data.length?data.map(item=><React.Fragment key={item.id}>{renderItem({item})}</React.Fragment>):ListEmptyComponent}</div>;
export const ActivityIndicator=()=> <span>loading</span>, RefreshControl=()=>null;
export const Alert={alert:()=>{throw new Error('WEB_NATIVE_ALERT_FORBIDDEN');}},Linking={openURL:async url=>f.routes.push({external:url})};
export const AppState={addEventListener:()=>({remove(){}})};
export const storage={async getItem(key){if(f.failRead)throw new Error('read failed');return f.values.get(key)??null;},async setItem(key,value){if(f.failWrite)throw new Error('write failed');f.values.set(key,value);}};
export default storage;
export async function commandSession(){if(!f.owner)throw new Error('MC_DEVICE_SESSION_REQUIRED');return {owner:f.owner,headers:{'x-higgins-device-session':'opaque-in-memory-fixture-only'}};}
export const getAuthGeneration=()=>f.epoch;
export const subscribeAuthChanges=listener=>{f.listeners.add(listener);return ()=>f.listeners.delete(listener);};
export const invalidateAuthState=()=>{f.epoch++;f.listeners.forEach(listener=>listener());};
export function useFocusEffect(callback){React.useEffect(callback,[callback]);}
export const useRouter=()=>({push:route=>f.routes.push(route),replace:route=>f.routes.push(route),back:()=>f.routes.push('back'),canGoBack:()=>false});
export const useLocalSearchParams=()=>f.params;
export const useLanguage=()=>({language:f.language,t:{docDetail:{back:'Back',title:'Analysis',higginsAnalysis:'Higgins',analysis:'Analysis',noAnalysis:'No analysis',viewInManus:'View in Manus'}}});
export const getDocumentAsync=async()=>{f.picks++;return f.picker??{canceled:true};};
export const readAsStringAsync=async()=>{f.nativeReads++;throw new Error('NATIVE_READER_ON_WEB');};
export const EncodingType={Base64:'base64'},ImpactFeedbackStyle={Light:'light'};
export const impactAsync=async()=>{};
export const trpc={higgins:{uploadPdf:{useMutation:()=>({mutateAsync:async input=>{f.uploads.push(input);if(f.upload)return f.upload(input);return {fileName:input.fileName,url:'https://files.example.org/test.pdf',higginsResponse:'Uploaded analysis',uploadedAt:'2026-12-12T00:00:00Z'};}})}}};
`;
const entry = `
import React from 'react';
import {createRoot} from 'react-dom/client';
import Docs from './app/(tabs)/docs.tsx';
import Detail from './app/(tabs)/doc-detail.tsx';
import * as auth from 'fixture:adapters';
window.__docsAuth=auth;
let root;
window.__mount=screen=>{root?.unmount();root=createRoot(document.getElementById('root'));root.render(screen==='detail'?<Detail/>:<Docs/>);};
window.__unmount=()=>root?.unmount();window.__ready=true;
`;
const checks = String.raw`
import json,sys
from playwright.sync_api import sync_playwright
checks=[]
with sync_playwright() as p:
    browser=p.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox','--disable-background-networking'])
    context=browser.new_context(viewport={'width':375,'height':850})
    network=[]
    context.route('**/*',lambda route:(network.append('blocked'),route.abort()))
    page=context.new_page()
    errors=[]
    page.on('pageerror',lambda error:errors.append(str(error)))
    def load(setup='',screen='docs'):
        page.goto('about:blank')
        page.set_content('<html><body style="background:#0A0C0E"><div id="root"></div></body></html>')
        page.add_script_tag(path=sys.argv[1])
        page.wait_for_function('window.__ready===true')
        if setup: page.evaluate(setup)
        page.evaluate('(screen)=>window.__mount(screen)',screen)
    seed="""()=>{const f=window.__docsFixture;const a={id:'a',fileName:'alpha.pdf',url:'https://files.example.org/a.pdf',higginsResponse:'Original analysis',uploadedAt:'2026-12-12T00:00:00Z'};f.values.set('higgins_docs_library_v1:owner-a',JSON.stringify([a]));f.values.set('higgins_chat_history_v3:owner-a',JSON.stringify([{id:'b',type:'pdf',pdfFileName:'beta.pdf',pdfUrl:'https://files.example.org/b.pdf',content:'Chat analysis',timestamp:'2026-12-12T01:00:00Z',delegationTaskId:'mc-task-not-share'}]));}"""
    load(seed)
    page.get_by_text('alpha.pdf',exact=True).wait_for();page.get_by_text('beta.pdf',exact=True).wait_for()
    page.get_by_role('textbox').fill('  ALPHA  ')
    assert page.get_by_text('alpha.pdf',exact=True).count()==1 and page.get_by_text('beta.pdf',exact=True).count()==0
    page.get_by_role('button',name='Zoekveld wissen').click()
    page.get_by_text('beta.pdf',exact=True).wait_for()
    checks.append('existing cache plus chat imports; trimmed case-insensitive search and clear')
    page.get_by_role('button',name='Bekijk analyse: beta.pdf').click()
    route=page.evaluate('window.__docsFixture.routes[0]')
    assert route['params']=={'docId':'b'} and 'higginsResponse' not in route['params']
    checks.append('card routes only docId, never content or task/share URL')
    page.once('dialog',lambda dialog:dialog.dismiss())
    page.get_by_role('button',name='Lokaal verbergen: beta.pdf').click()
    assert page.get_by_text('beta.pdf',exact=True).count()==1
    page.once('dialog',lambda dialog:dialog.accept())
    page.get_by_role('button',name='Lokaal verbergen: beta.pdf').click()
    page.get_by_text('beta.pdf',exact=True).wait_for(state='detached')
    page.get_by_role('button',name='Verversen',exact=True).click()
    page.wait_for_function('!document.body.innerText.includes("Laden…")')
    assert page.get_by_text('beta.pdf',exact=True).count()==0
    assert page.evaluate('window.__docsFixture.uploads.length')==0
    checks.append('real browser confirm cancel/accept; local tombstone prevents chat reimport')
    page.evaluate("()=>{const f=window.__docsFixture;f.params={docId:'a',fileName:'forged.pdf',higginsResponse:'FORGED',taskId:'mc-task'};window.__mount('detail');}")
    page.get_by_text('alpha.pdf',exact=True).wait_for()
    assert 'Original analysis' in page.locator('body').inner_text() and 'FORGED' not in page.locator('body').inner_text()
    assert page.get_by_text('View in Manus',exact=True).count()==0
    page.get_by_role('button',name='Terug naar documenten').click()
    assert page.evaluate('window.__docsFixture.routes.includes("/(tabs)/docs")')
    checks.append('detail loads owner record ignoring injected URL content; MC task has no fake share; back falls back to Docs')
    load("()=>{window.__docsFixture.params={docId:'unknown',higginsResponse:'FORGED'};}",screen='detail')
    page.get_by_text('Document niet gevonden in uw bibliotheek.',exact=True).wait_for()
    assert 'FORGED' not in page.locator('body').inner_text()
    checks.append('unknown deep link fails closed')
    load(seed)
    page.get_by_text('alpha.pdf',exact=True).wait_for()
    page.evaluate("()=>{window.__docsFixture.owner='owner-b';window.__docsAuth.invalidateAuthState();}")
    page.get_by_text('alpha.pdf',exact=True).wait_for(state='detached')
    page.get_by_text('beta.pdf',exact=True).wait_for(state='detached')
    checks.append('auth invalidation immediately clears previous-owner UI')
    load(r"""()=>{const f=window.__docsFixture;f.picker={canceled:false,assets:[{uri:'blob:synthetic',name:'web.pdf',mimeType:'application/pdf',size:14,file:new File(['%PDF-1.7\ntest'],'web.pdf',{type:'application/pdf'})}]};}""")
    page.get_by_role('button',name='+ Upload',exact=True).wait_for(state='visible')
    page.wait_for_function('!Array.from(document.querySelectorAll("button")).find(b=>b.innerText==="+ Upload").disabled')
    page.get_by_role('button',name='+ Upload',exact=True).click()
    page.get_by_text('web.pdf',exact=True).wait_for()
    assert page.evaluate('window.__docsFixture.nativeReads')==0
    upload=page.evaluate('window.__docsFixture.uploads[0]')
    assert upload['base64']=='JVBERi0xLjcKdGVzdA==' and upload['mimeType']=='application/pdf'
    checks.append('real browser File.arrayBuffer reaches upload once, never native reader')
    load("""()=>{const f=window.__docsFixture;f.picker={canceled:false,assets:[{uri:'blob:synthetic',name:'bad.pdf',mimeType:'application/pdf',file:new File(['not PDF'],'bad.pdf')}]};}""")
    page.wait_for_function('!Array.from(document.querySelectorAll("button")).find(b=>b.innerText==="+ Upload").disabled')
    page.get_by_role('button',name='+ Upload',exact=True).click()
    page.get_by_role('alert').filter(has_text='geldige, niet-lege PDF').wait_for()
    assert page.evaluate('window.__docsFixture.uploads.length')==0
    checks.append('invalid PDF is visibly rejected on web before upload')
    load(r"""()=>{const f=window.__docsFixture;f.picker={canceled:false,assets:[{uri:'blob:synthetic',name:'late.pdf',mimeType:'application/pdf',file:new File(['%PDF-1.7\ntest'],'late.pdf')}]};f.upload=()=>new Promise(resolve=>window.__resolveUpload=resolve);}""")
    page.wait_for_function('!Array.from(document.querySelectorAll("button")).find(b=>b.innerText==="+ Upload").disabled')
    page.get_by_role('button',name='+ Upload',exact=True).click()
    page.wait_for_function('window.__docsFixture.uploads.length===1')
    page.evaluate("()=>{const f=window.__docsFixture;f.owner='owner-b';window.__docsAuth.invalidateAuthState();window.__resolveUpload({fileName:'late.pdf',url:'https://files.example.org/late.pdf',higginsResponse:'Late',uploadedAt:'2026-12-12T00:00:00Z'});}")
    page.wait_for_timeout(100)
    assert page.get_by_text('late.pdf',exact=True).count()==0
    assert not page.evaluate('Array.from(window.__docsFixture.values.values()).some(value=>value.includes("late.pdf"))')
    checks.append('late upload after owner change cannot persist or restore private content')
    for language,label in [('de','Dokumente'),('en','Documents')]:
        load("()=>{window.__docsFixture.language='%s';}"%language)
        page.get_by_text(label,exact=True).wait_for()
    checks.append('local DE and EN screen copy renders')
    assert not network, network
    assert not errors, errors
    browser.close()
print(json.dumps({'checks':checks,'count':len(checks),'network_attempts':len(network),'page_errors':errors}))
`;

describe("offline document web screen integration", () => {
  it("exercises real screen handlers and effects with no network, provider, DB or device", async () => {
    const dir = mkdtempSync(join(tmpdir(), "docs-web-"));
    const bundle = join(dir, "bundle.js");
    try {
      await build({
        stdin: { contents: entry, resolveDir: process.cwd(), sourcefile: "document-library-web-entry.tsx", loader: "tsx" },
        outfile: bundle, bundle: true, format: "iife", platform: "browser", jsx: "automatic", logLevel: "silent",
        define: { "process.env.NODE_ENV": '"test"' },
        plugins: [{ name: "closed-document-boundaries", setup(build) {
          build.onResolve({ filter: /^(fixture:adapters|react-native|expo-router|expo-haptics|expo-document-picker|expo-file-system\/legacy|@react-native-async-storage\/async-storage|@\/components\/(screen-container|app-background)|@\/lib\/(trpc|language-provider|command-task-runtime|_core\/auth))$/ }, () => ({ path: "adapters", namespace: "docs-fixture" }));
          build.onResolve({ filter: /^@\// }, args => ({ path: join(process.cwd(), args.path.slice(2) + (args.path.endsWith("document-library") ? ".ts" : "")) }));
          build.onLoad({ filter: /.*/, namespace: "docs-fixture" }, () => ({ contents: adapters, loader: "tsx", resolveDir: process.cwd() }));
        } }],
      });
      const output = execFileSync("python3", ["-c", checks, bundle], { encoding: "utf8", timeout: 60_000, maxBuffer: 100_000 });
      const result = JSON.parse(output.trim());
      expect(result.network_attempts).toBe(0); expect(result.page_errors).toEqual([]); expect(result.count).toBe(10);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 80_000);
});
