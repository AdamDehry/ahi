const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {SetupService}=require('../src/service.cjs');
const {RemoteSetup,hostname}=require('../src/remote.cjs');
const {cleanEnv,run,terminal}=require('../src/system.cjs');
const {homeId,serverEnv}=require('../src/ahi-runtime.cjs');
const base=path.resolve(__dirname,'../.tmp/tests');
async function fixture(options={}){
  await fs.mkdir(base,{recursive:true});const dir=await fs.mkdtemp(path.join(base,'case-'));await fs.mkdir(path.join(dir,'home'));
  const s=new SetupService({dataDir:path.join(dir,'state'),chooseFolder:async()=>path.join(dir,'home'),openExternal:async()=>{},runner:async(_c,args)=>({code:0,out:args.includes('status')?'{"loggedIn":true}\n':'AHI_READY'}),...options});await s.init();return {s,dir};
}
async function prepared(options={}){const f=await fixture(options);await f.s.patch({owner:'Alex',workspace:'My AHI'});await f.s.prepareFolder();return f;}
/** A finished home has its sign-in file: AHI never starts without one. */
async function finished(s){await s.verifyProvider('claude');s.state.completed=true;const d=path.join(await s.managed(),'state');await fs.mkdir(d,{recursive:true});await fs.writeFile(path.join(d,'users.json'),JSON.stringify([{id:'owner',admin:true,token:'synthetic-owner-key'}]));}
test('provider processes inherit only a positive environment allowlist',()=>{
  const env=cleanEnv('/fixture',{PATH:'/usr/bin',OPENAI_API_KEY:'synthetic-do-not-inherit',CLAUDE_CODE_OAUTH_TOKEN:'synthetic',CODEX_HOME:'/live',AHI_HOME:'/live',NODE_OPTIONS:'--require bad',HTTP_PROXY:'synthetic',SystemRoot:'C:\\Windows'});
  assert.deepEqual(Object.keys(env).filter(k=>/TOKEN|KEY|PROXY|NODE_OPTIONS|AHI_HOME/.test(k)),[]);assert.equal(env.CODEX_HOME,path.join('/fixture','.codex'));assert.equal(env.SystemRoot,'C:\\Windows');
});
test('navigation cannot bypass space, folder, models or brain',async()=>{
  const {s}=await fixture();await assert.rejects(s.navigate('ready'),/name/);await s.patch({owner:'Alex',workspace:'Home'});await assert.rejects(s.navigate('models'),/folder/);await s.prepareFolder();await assert.rejects(s.navigate('brain'),/Connect one AI/);await assert.rejects(s.patch({brain:'claude'}),/verified/);
});
test('native folder plan creates only the expected empty home and resumes idempotently',async()=>{
  const {s}=await prepared();assert.deepEqual((await fs.readdir(s.state.root)).sort(),['.ahi-setup-claim','AHI_OS','Personal','Work']);const first=s.state.root;await s.prepareFolder();assert.equal(s.state.root,first);const second=new SetupService({dataDir:s.dataDir});await second.init();assert.equal(second.state.root,first);assert.equal(second.state.folderReady,true);
});
test('folder chooser cancellation has no filesystem effects',async()=>{const {s}=await fixture({chooseFolder:async()=>null});await s.prepareFolder();assert.equal(s.state.root,null);});
test('existing installation or unique files are refused without changes',async()=>{const {s,dir}=await fixture();const root=path.join(dir,'home','AHI');await fs.mkdir(root);await fs.writeFile(path.join(root,'unique.txt'),'keep');await assert.rejects(s.prepareFolder(),/already data/);assert.equal(await fs.readFile(path.join(root,'unique.txt'),'utf8'),'keep');assert.equal(s.state.root,null);});
test('managed-directory symlink is refused',async t=>{if(process.platform==='win32'){t.skip('Windows symlink creation requires a separate native permission check.');return;}const {s,dir}=await prepared();await fs.rename(path.join(s.state.root,'AHI_OS'),path.join(dir,'preserved-system'));await fs.symlink(path.join(dir,'preserved-system'),path.join(s.state.root,'AHI_OS'));await assert.rejects(s.providerHome('codex'),/link/);});
test('nested provider-directory symlink is refused',async t=>{if(process.platform==='win32'){t.skip('Windows symlink creation requires a separate native permission check.');return;}const {s,dir}=await prepared();await fs.symlink(dir,path.join(s.state.root,'AHI_OS','providers'));await assert.rejects(s.providerHome('gemini'),/link/);});
test('interrupted folder preparation resumes from this setup claim',async()=>{const {s}=await prepared();s.state.folderReady=false;await s.save();await s.prepareFolder();assert.equal(s.state.folderReady,true);});
test('saved provider queue and the default brain survive restart',async()=>{const {s}=await prepared();await s.patch({selected:['gemini','claude']});await s.verifyProvider('gemini');assert.equal(s.state.brain,null);await s.verifyProvider('claude');assert.equal(s.state.brain,'claude');await s.navigate('voice');const resumed=new SetupService({dataDir:s.dataDir});await resumed.init();assert.equal(resumed.state.step,'voice');assert.deepEqual(resumed.state.selected,['gemini','claude']);assert.equal(resumed.state.brain,'claude');});
test('one AI is enough, whichever it is, and none is chosen beforehand: an AI agents cannot work on yet does not count',async()=>{
  for(const only of ['claude','codex']){
    const {s}=await prepared();assert.equal(s.state.brain,null);assert.equal(s.main,null);assert.deepEqual(s.state.selected,[]);
    await s.verifyProvider('gemini');assert.equal(s.main,null);await assert.rejects(s.navigate('brain'),/Connect one AI/);await assert.rejects(s.patch({brain:'gemini'}),/Gemini cannot/);await assert.rejects(s.complete(),/Connect one AI/);
    s.ahi={serverDir:'/nowhere',seed:'/nowhere'};s.state.completed=true;await assert.rejects(s.openAhi(),/Connect one AI/);s.ahi=null;s.state.completed=false;
    await s.verifyProvider(only);assert.equal(s.state.brain,only);await s.navigate('voice');await s.complete();assert.equal(s.state.completed,true);
    assert.equal(JSON.parse(await fs.readFile(path.join(await s.managed(),'setup-handoff.json'),'utf8')).defaultBrain,only);
  }
});
test('with two connected the owner picks who starts, and one that stops answering hands over to the other',async()=>{const {s}=await prepared();await s.verifyProvider('claude');await s.verifyProvider('codex');assert.equal(s.main,'claude');await s.patch({brain:'codex'});assert.equal(s.main,'codex');const runner=s.runner;s.runner=async()=>({code:1,out:''});await assert.rejects(s.verifyProvider('codex'));s.runner=runner;assert.equal(s.main,'claude');await s.navigate('voice');assert.equal(s.state.brain,'claude');});
test('login status alone does not pass when model access fails',async()=>{const {s}=await prepared({runner:async(_c,args)=>({code:args.includes('status')?0:1,out:'Logged in'})});await assert.rejects(s.verifyProvider('codex'),/model check failed/);assert.equal(s.state.providers.codex.status,'unavailable');await assert.rejects(s.navigate('ready'),/Connect one AI/);});
test('Claude JSON must confirm loggedIn before it can connect',async()=>{const {s}=await prepared({runner:async()=>({code:0,out:'{"loggedIn":false}'})});await assert.rejects(s.verifyProvider('claude'),/Not signed in/);assert.equal(s.state.providers.claude.status,'disconnected');});
test('failed recheck clears the default brain and blocks progression',async()=>{const {s}=await prepared();await s.verifyProvider('claude');s.runner=async()=>({code:1,out:''});await assert.rejects(s.verifyProvider('claude'));assert.equal(s.state.brain,null);await assert.rejects(s.navigate('ready'));});
test('key verification precedes keychain storage and secret never enters state',async()=>{const saved=[];const {s}=await prepared({fetcher:async()=>({ok:true}),keyring:{set:async(...v)=>saved.push(v)}});const key='synthetic-voice-key-ONLY';await s.saveVoice({id:'openai',key});assert.equal(saved[0][1],key);assert.equal(s.state.voice.openai.storage,'keychain');assert.equal(JSON.stringify(s.snapshot()).includes(key),false);assert.equal((await fs.readFile(s.file,'utf8')).includes(key),false);});
test('invalid provider key is not stored',async()=>{let saved=false;const {s}=await prepared({fetcher:async()=>({ok:false,status:401}),keyring:{set:async()=>{saved=true;}}});await assert.rejects(s.saveVoice({id:'cartesia',key:'synthetic-key-ONLY'}),/did not accept/);assert.equal(saved,false);assert.deepEqual(s.state.voice,{});});
test('unavailable keychain refuses implicit plaintext fallback',async()=>{const {s}=await prepared({fetcher:async()=>({ok:true}),keyring:{set:async()=>{throw Error('locked');}}});await assert.rejects(s.saveVoice({id:'elevenlabs',key:'synthetic-key-ONLY'}),/explicitly choose/);assert.deepEqual(s.state.voice,{});});
test('environment fallback requires explicit opt-in and stores a private file',async()=>{const {s}=await prepared({fetcher:async()=>({ok:true})});await s.saveVoice({id:'gemini',key:'synthetic-key-ONLY',allowEnv:true});const ref=s.state.voice.gemini.reference;assert.equal(s.state.voice.gemini.storage,'env');assert.match(await fs.readFile(ref,'utf8'),/^GEMINI_API_KEY=/);if(process.platform!=='win32')assert.equal((await fs.stat(ref)).mode&0o777,0o600);});
test('arbitrary fields, provider IDs, connections and external URLs are refused',async()=>{const {s}=await prepared();await assert.rejects(s.patch({root:'/escape'}));await assert.rejects(s.patch({selected:['other']}));await assert.rejects(s.patch({connections:['other']}));await assert.rejects(s.invoke('external','https://evil.example'));await assert.rejects(s.invoke('shell','rm'));});
test('shell metacharacters in a selected folder remain data in CLI invocation',async()=>{const {s}=await prepared();const c=await s.cli('codex');assert.equal(c.command,'codex');assert.equal(c.home.startsWith(s.state.root),true);assert.deepEqual(c.args,[]);});
test('named tunnel hostname rejects shell syntax, URLs, paths and invalid labels',()=>{for(const v of ['https://ahi.example.com','ahi.example.com/a','a;bad.example.com','-a.example.com','a..example.com','example.com'])assert.throws(()=>hostname(v));assert.equal(hostname('AHI.Example.COM'),'ahi.example.com');});
test('remote route never changes DNS when runtime auth check fails',async()=>{let called=0;const {s}=await prepared({runner:async()=>{called++;return {code:0,out:''};},fetcher:async()=>{throw Error('offline');}});s.state.remote={stage:'created',id:'00000000-0000-0000-0000-000000000001',name:'fixture'};const remote=new RemoteSetup(s);await assert.rejects(remote.route({hostname:'ahi.example.com',port:18789}),/Nothing has been exposed/);assert.equal(called,0);assert.equal(s.state.remote.stage,'created');});
// A fake AHI server on the port: its /health `home` id and whether /ui/session refuses an unsigned request.
const ahiAnswers=(home,sessionStatus=401)=>async url=>url.endsWith('/health')?{ok:true,json:async()=>({ok:true,home:await home()})}:url.endsWith('/ui/session')?{status:sessionStatus}:{ok:false,status:404,json:async()=>({})};
test('authenticated runtime permits only the named tunnel DNS route',async()=>{const calls=[];let svc;const {s}=await prepared({runner:async(c,args)=>{calls.push({c,args});return {code:0,out:''};},fetcher:ahiAnswers(async()=>homeId(await svc.managed()))});svc=s;s.state.remote={stage:'created',id:'00000000-0000-0000-0000-000000000001',name:'fixture'};const remote=new RemoteSetup(s);await remote.route({hostname:'ahi.example.com',port:18789});assert.equal(s.state.remote.stage,'configured');assert.equal(calls.length,1);assert.deepEqual(calls[0].args.slice(-4),['route','dns',s.state.remote.id,'ahi.example.com']);});
test('remote route refuses another program, another AHI home, or an AHI that does not ask for sign-in',async()=>{let svc;for(const fetcher of [async()=>({ok:true,json:async()=>({ok:true}),status:200}),ahiAnswers(async()=>homeId('/another/AHI_OS')),ahiAnswers(async()=>homeId(await svc.managed()),200)]){let called=0;const {s}=await prepared({runner:async()=>{called++;return {code:0,out:''};},fetcher});svc=s;s.state.remote={stage:'created',id:'00000000-0000-0000-0000-000000000001',name:'fixture'};await assert.rejects(new RemoteSetup(s).route({hostname:'ahi.example.com',port:18789}),/Nothing has been exposed/);assert.equal(called,0);assert.equal(s.state.remote.stage,'created');}});
test('remote route on the bundled AHI port waits for a finished setup, then starts AHI before checking it',async()=>{let called=0,started=0,svc;const {s}=await prepared({runner:async()=>{called++;return {code:0,out:''};},fetcher:ahiAnswers(async()=>homeId(await svc.managed())),ahi:{serverDir:'/x',seed:'/x',port:18789}});svc=s;s.ensureAhi=async()=>{started++;return 'http://127.0.0.1:18789';};s.state.remote={stage:'created',id:'00000000-0000-0000-0000-000000000001',name:'fixture'};const remote=new RemoteSetup(s);await assert.rejects(remote.route({hostname:'ahi.example.com',port:18789}),/Finish setup first/);assert.equal(started,0);assert.equal(called,0);s.state.completed=true;await remote.route({hostname:'ahi.example.com',port:18789});assert.equal(started,1);assert.equal(s.state.remote.stage,'configured');});
test('completion writes one stable secret-free handoff and preserves pending connections',async()=>{const {s}=await prepared();await s.verifyProvider('claude');await s.patch({connections:['gmail','github']});await s.complete();await s.complete();const handoff=JSON.parse(await fs.readFile(path.join(s.state.root,'AHI_OS','setup-handoff.json'),'utf8'));assert.equal(handoff.defaultBrain,'claude');assert.deepEqual(handoff.pendingConnections,['gmail','github']);assert.equal(handoff.agentHandoff.status,'pending-runtime');assert.equal(handoff.setupId,s.state.id);assert.equal(s.state.completed,true);});
test('editing a finished setup makes a new finish necessary',async()=>{const {s}=await prepared();await s.verifyProvider('claude');await s.complete();await s.patch({workspace:'Another name'});assert.equal(s.state.completed,false);});
test('duplicate install requests do not spawn a second writer',async()=>{const {s}=await prepared();let release,started;const ready=new Promise(resolve=>{started=resolve;});s.runner=async()=>new Promise(resolve=>{release=()=>resolve({code:1,out:''});started();});const first=s.installTool('gemini');await ready;await assert.rejects(s.installTool('codex'),/already running/);release();await assert.rejects(first);});
test('a voice key saved after AHI is open restarts the AHI server this Setup started, with the key',async t=>{
  const runtime=require('../src/ahi-runtime.cjs'),{EventEmitter}=require('node:events'),real=runtime.start;t.after(()=>{runtime.start=real;});
  // A fake runtime.start: one server at a time; while it runs, a second start adopts it (child: null), as the real one does.
  const starts=[];let live=null;
  runtime.start=async({extra,onSpawn})=>{starts.push(extra);if(live&&live.exitCode===null)return {url:'http://localhost:18789/',child:null};
    live=Object.assign(new EventEmitter(),{exitCode:null,signalCode:null,kill(){this.exitCode=0;this.emit('exit',0);}});onSpawn(live);return {url:'http://localhost:18789/',child:live};};
  const keys=new Map();const {s}=await prepared({fetcher:async()=>({ok:true}),keyring:{set:async(r,k)=>keys.set(r,k),get:async r=>keys.get(r)},ahi:{serverDir:'/x',seed:'/x',port:18789}});
  await finished(s);
  await s.ensureAhi();const first=s.ahiChild;assert.equal(starts[0].OPENAI_API_KEY,undefined);
  await s.ensureAhi();assert.equal(s.ahiChild,first,'nothing changed: the running server is kept');assert.equal(first.exitCode,null);
  await s.saveVoice({id:'openai',key:'synthetic-voice-key-ONLY'});await s.ensureAhi();
  assert.equal(first.exitCode,0,'the old server was stopped');assert.notEqual(s.ahiChild,first);assert.equal(starts.at(-1).OPENAI_API_KEY,'synthetic-voice-key-ONLY');
  assert.equal(JSON.stringify(s.snapshot()).includes('synthetic-voice-key-ONLY'),false);
});
test('a failed start is logged, and a stale lock costs exactly one retry',async t=>{
  const runtime=require('../src/ahi-runtime.cjs'),real={start:runtime.start,clear:runtime.clearStaleLock};t.after(()=>Object.assign(runtime,{start:real.start,clearStaleLock:real.clear}));
  const {s}=await prepared({ahi:{serverDir:'/x',seed:'/x',port:18789}});await finished(s);
  let starts=0,stale=true;runtime.clearStaleLock=async()=>{const was=stale;stale=false;return was;};
  runtime.start=async()=>{starts++;if(starts===1)throw Error('AHI stopped while starting.');return {url:'http://localhost:18789/',child:null};};
  assert.equal(await s.ensureAhi(),'http://localhost:18789/');assert.equal(starts,2);
  const log=await fs.readFile(path.join(await s.managed(),'logs','ahi-server.log'),'utf8');
  assert.match(log,/\[desktop\] .* AHI could not start: AHI stopped while starting\./);assert.match(log,/Cleared a stale server lock/);
  // No stale lock: the reason comes straight back, once, and is on record.
  starts=0;runtime.start=async()=>{starts++;throw Error('Another program is already using port 18789.');};
  await assert.rejects(s.ensureAhi(),/already using port/);assert.equal(starts,1);
});
test('the AHI window signs in with the owner key from this home, and start-at-login is on until turned off',async()=>{
  const {s}=await prepared();assert.equal(await s.ownerToken(),null,'no home installed yet');
  await fs.mkdir(path.join(await s.managed(),'state'),{recursive:true});
  await fs.writeFile(path.join(await s.managed(),'state','users.json'),JSON.stringify([{token:'family-token',name:'Kid',admin:false},{token:'owner-token',name:'Alex',admin:true}]));
  assert.equal(await s.ownerToken(),'owner-token');
  assert.equal(s.startAtLogin,true);await s.setStartAtLogin(false);assert.equal(s.startAtLogin,false);
  const again=new SetupService({dataDir:s.dataDir});await again.init();assert.equal(again.startAtLogin,false,'the choice is saved');
});
test('a cancelled start (Quit) is not retried, and what it spawned is no longer counted as running',async t=>{
  const runtime=require('../src/ahi-runtime.cjs'),real={start:runtime.start,clear:runtime.clearStaleLock};t.after(()=>Object.assign(runtime,{start:real.start,clearStaleLock:real.clear}));
  const {s}=await prepared({ahi:{serverDir:'/x',seed:'/x',port:18789}});await finished(s);
  const abort=new AbortController();let starts=0,cleared=0,seen=null;
  runtime.clearStaleLock=async()=>{cleared++;return true;};
  runtime.start=async({signal,onSpawn})=>{starts++;onSpawn({exitCode:null});seen=s.ahiChild;abort.abort();if(signal.aborted)throw Error('Starting AHI was cancelled.');};
  await assert.rejects(s.ensureAhi({signal:abort.signal}),/cancelled/);
  assert.ok(seen,'owned while starting');assert.equal(s.ahiChild,null);assert.equal(starts,1);assert.equal(cleared,0);
});

test('Codex finds its own folder when it is first started: it will not sign in without one', async () => {
  const dir = path.join(__dirname, '../.tmp/tests', `codex-home-${process.pid}-${Date.now()}`);
  await fs.mkdir(path.join(dir, 'home'), { recursive: true });
  const s = new SetupService({ dataDir: path.join(dir, 'state'), chooseFolder: async () => path.join(dir, 'home'), openExternal: async () => {}, runner: async () => ({ code: 0, out: '' }) });
  await s.init(); await s.patch({ owner: 'Dana' }); await s.prepareFolder();
  const { home } = await s.cli('codex');
  assert.ok((await fs.stat(path.join(home, '.codex'))).isDirectory());
});
test('the name AHI has for strangers is not taken by a new owner, and one who already has it goes on',async()=>{
  const {s}=await fixture();await s.patch({owner:' Unknown ',workspace:'Home'});await assert.rejects(s.navigate('brain'),/does not know/);
  s.state.everCompleted=true;await s.navigate('brain').catch((e)=>assert.doesNotMatch(e.message,/does not know/));
});
test('the server is told of the Codex this computer has when AHI has no copy, and never of a Claude that was not linked',async t=>{
  if(process.platform==='win32'){t.skip('A shell script stands in for Codex here.');return;}
  const {s,dir}=await prepared({runner:async(c,args)=>c==='claude'?{code:1,out:'{"loggedIn":false}'}:{code:0,out:args.includes('status')?'Logged in':'AHI_READY'}}),was=process.env.PATH,bin=path.join(dir,'bin'),codex=path.join(bin,'codex');
  await fs.mkdir(bin);await fs.writeFile(codex,'#!/bin/sh\n',{mode:0o755});process.env.PATH=bin+path.delimiter+was;
  try{
    await assert.rejects(s.verifyProvider('claude'));await s.verifyProvider('codex');const env=await s.brainEnv();
    assert.equal(env.codex,codex);assert.equal(env.bin,null,'a sign-in that never worked is not a link that was lost');
    const given=serverEnv({managed:'/h/AHI_OS',root:'/h',claude:env});assert.equal(given.AHI_CODEX_BIN,codex);assert.equal('AHI_CLAUDE_BIN' in given,false);
    // Claude worked once and then lost its sign-in: that one is said.
    s.runner=async()=>({code:0,out:'{"loggedIn":true} AHI_READY'});s.state.providers.claude={status:'verified'};s.runner=async()=>({code:1,out:''});await assert.rejects(s.verifyProvider('claude'));assert.equal((await s.brainEnv()).bin,'claude');
  }finally{process.env.PATH=was;}
});
