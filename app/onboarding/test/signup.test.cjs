// The four-screen sign-up: a stand-in for Hostinger that records every call, and the real server side answering under
// the server's name.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const {EventEmitter}=require('node:events');
const {execFileSync,spawnSync}=require('node:child_process');
const {SetupService}=require('../src/service.cjs');
const {SignUp,sshKey}=require('../src/signup.cjs');
const {Hostinger,ALLOWED,plainUbuntu,nearest}=require('../src/hostinger.cjs');
const {serverScript,caddyfile}=require('../src/server-script.cjs');
const {startServerAgent,hash}=require('../src/server-agent.cjs');
const {OfficialPrompt,plain}=require('../src/official-prompt.cjs');
const {atomic,run}=require('../src/system.cjs');
const {ownOnly}=require('../src/vault-key.cjs');
const TOKEN='made-up-hostinger-token-0123456789',HOST='srv1234567.hstgr.cloud',SHA='a'.repeat(64);
const tmp=async name=>{const d=path.join(__dirname,'../.tmp/tests',`${name}-${process.pid}-${Math.random().toString(36).slice(2)}`);await fs.mkdir(d,{recursive:true});return d;};
/** What a test opened, ended after it whether it passed or not: a server left open keeps the whole run waiting. */
const opened=[];test.afterEach(async()=>{for(const end of opened.splice(0))await end();});
const until=async(what,ok)=>{for(let i=0;i<400;i++){if(await ok())return;await new Promise(r=>setTimeout(r,10));}assert.fail(`never: ${what}`);};
/** Hostinger as its published description has it. vms: the account's servers. */
function hostinger(vms,{lose=false,refuse=false}={}){
  const calls=[],scripts=new Map();
  const fetcher=async(url,{method='GET',headers,body}={})=>{
    const p=url.replace('https://developers.hostinger.com/api/vps/v1','');calls.push(`${method} ${p}`);
    const say=(status,v)=>new Response(JSON.stringify(v),{status});
    if(headers.Authorization!==`Bearer ${TOKEN}`)return say(401,{message:'Unauthenticated'});
    if(p==='/virtual-machines')return say(200,vms);
    if(p==='/templates')return say(200,[{id:1,name:'Ubuntu 24.04 with Docker'},{id:2,name:'Debian 12'},{id:7,name:'Ubuntu 24.04 LTS'}]);
    if(p==='/data-centers')return say(200,[{id:9,continent:'Europe'},{id:19,continent:'North America'}]);
    if(p==='/post-install-scripts'){scripts.set(55,JSON.parse(body).content);return say(200,{id:55});}
    if(method==='DELETE'){scripts.delete(55);return say(200,{message:'ok'});}
    const vm=vms.find(v=>p.startsWith(`/virtual-machines/${v.id}`));
    if(p.endsWith('/setup')){
      if(refuse)return say(422,{message:`Not now ${TOKEN}`});
      assert.equal(vm.state,'initial','setup only ever reaches a new server');vm.state='creating';vm.asked=JSON.parse(body);
      if(lose)throw new TypeError('the line dropped');
      return say(200,vm);
    }
    return say(200,vm);
  };
  return {calls,scripts,fetcher,vms};
}
const vm=(id,state='initial',more={})=>({id,hostname:HOST,state,actions_lock:'unlocked',plan:'KVM 2',cpus:2,memory:8192,data_center_id:null,ipv4:null,...more});
/** AHI's server as Setup started it: it answers for a device code on their private line. Its port is another program's. */
class Child extends EventEmitter{exitCode=null;signalCode=null;connected=true;static asked=[];send(m,done){done?.(null);if(m.type==='ahi:new-code')Child.asked.push(m.opens);if(m.type==='ahi:new-code')setImmediate(()=>this.emit('message',{type:'ahi:new-code',id:m.id,code:'ABCD-EFGH',until:'later'}));}}
/** The far side: the real agent, reached by the server's name. */
async function far(claim){
  const dir=await tmp('far'),home=path.join(dir,'ahi');await fs.mkdir(home,{recursive:true});
  const heard=[],ahi=http.createServer((q,r)=>{heard.push(JSON.stringify([q.url,q.headers]));r.setHeader('Content-Type','application/json');r.end('{"code":"FROM-HERE"}');});
  await new Promise(ok=>ahi.listen(0,'127.0.0.1',ok));
  const x=await startServerAgent({dataDir:path.join(dir,'setup'),parent:home,host:HOST,claim,port:0,agent:{retryMs:20},service:{ahi:{serverDir:dir,seed:dir,port:ahi.address().port},
    runner:async(_c,args)=>({code:0,out:args.includes('status')?'{"loggedIn":true}':'AHI_READY',err:''})}});
  let starts=0;
  Object.assign(x.service,{installTool:async()=>({installed:true}),ownerToken:async()=>'owner-key',
    complete:async()=>{x.service.state.completed=true;x.service.freshToken='owner-key';return x.service.save();},
    ensureAhi:async()=>{starts++;x.service.ahiUrl='http://localhost';x.service.ahiChild=new Child();},stopAhi:async()=>{}});
  const close=async()=>{await x.agent.stop();await new Promise(ok=>ahi.close(ok));};opened.push(close);
  return {...x,dir,home,heard,starts:()=>starts,close};
}
/** As a browser or app out there reaches it: by name, with whatever headers it likes. */
const reach=(port,url,{method='GET',headers={},body}={})=>new Promise((ok,no)=>{const u=new URL(url);const q=http.request({port,host:'127.0.0.1',path:u.pathname,method,headers:{Host:u.host,...headers}},r=>{let b='';r.on('data',d=>b+=d);r.on('end',()=>ok(new Response(b,{status:r.statusCode})));});q.on('error',no);q.end(body);});
async function near(api,{port=null,repo=true}={}){
  const dir=await tmp('near'),home=path.join(dir,'home'),serverDir=path.join(dir,'server');await fs.mkdir(home,{recursive:true});await fs.mkdir(serverDir,{recursive:true});
  if(repo)await fs.writeFile(path.join(serverDir,'release.json'),'{"repo":"someone/ahi","tag":"v0.3.0"}');
  const pages=[],net={port};
  const fetcher=async(url,o)=>{
    if(url.startsWith('https://api.github.com/'))return new Response(JSON.stringify({assets:[{name:'AHI-Setup-0.3.0-linux-x86_64.AppImage',digest:`sha256:${SHA}`,browser_download_url:'https://github.com/someone/ahi/releases/download/v0.3.0/AHI-Setup-0.3.0-linux-x86_64.AppImage'}]}));
    if(url.startsWith(`https://${HOST}/`)){if(!net.port)throw new TypeError('no such host');return reach(net.port,url,o);}
    return api.fetcher(url,o);
  };
  const make=async({offered=true,...more}={})=>{
    const service=new SetupService({dataDir:path.join(dir,'setup'),chooseFolder:async()=>null,openExternal:async u=>{pages.push(u);},ahi:{serverDir,seed:dir,port:1}});await service.init();
    const up=new SignUp(service,{config:{on:true,serverOffered:offered,hostinger:{...require('../src/signup-config.cjs').hostinger}},fetcher,pollMs:10,home,...more});opened.push(()=>up.stop());await up.init();return up;
  };
  return {dir,home,pages,net,make};
}
const files=async dir=>(await fs.readdir(dir,{recursive:true,withFileTypes:true})).filter(f=>f.isFile()).map(f=>path.join(f.parentPath||f.path,f.name));

test('the Hostinger client can only make the few calls a sign-up needs',async()=>{
  const spec=['POST /virtual-machines','POST /virtual-machines/1/recreate','POST /virtual-machines/1/stop','POST /virtual-machines/1/restart','DELETE /virtual-machines/1/snapshot','PUT /virtual-machines/1/root-password','POST /virtual-machines/1/recovery','GET /../../billing/v1/catalog','POST /virtual-machines/1/setup/../recreate','POST /virtual-machines/1/setup\n'];
  let sent=0;const h=new Hostinger(TOKEN,{fetcher:async()=>{sent++;return new Response('{}');}});
  for(const s of spec){const i=s.indexOf(' ');await assert.rejects(h.call(s.slice(0,i),s.slice(i+1)),{code:'not-allowed'},s);}
  assert.equal(sent,0);assert.equal(ALLOWED.length,7);
  assert.ok(!JSON.stringify(h).includes(TOKEN)&&!require('node:util').inspect(h,{depth:5,showHidden:true}).includes(TOKEN),'the token shows in nothing that prints it');
  assert.throws(()=>new Hostinger('two words'),{code:'token-shape'});
  assert.equal(plainUbuntu([{id:1,name:'Ubuntu 24.04 with CloudPanel'},{id:3,name:'Ubuntu 24.04'}]).id,3);
  const c=[{id:1,continent:'Europe'},{id:2,continent:'North America'},{id:3,continent:'Asia'}];
  assert.deepEqual(['America/New_York','Asia/Jerusalem','Asia/Tokyo','Etc/UTC'].map(z=>nearest(c,null,z)),[2,1,3,1]);assert.equal(nearest(c,8,'Asia/Tokyo'),8);
});

test('a new server, start to finish: set up once, claimed once, and the token is nowhere',async()=>{
  const api=hostinger([vm(1,'running'),vm(2)]),n=await near(api),up=await n.make();
  await up.you({owner:'Dana',language:'en'});await up.go('where');
  await assert.rejects(up.go('ais'),/where/i);
  let v=await up.token(TOKEN);
  assert.equal(v.server.say,'choose');assert.deepEqual(v.server.choose.map(x=>x.id),[2],'a server with anything on it is never offered');
  assert.equal((await up.choose(1)).server.say,'not-new','and cannot be named either');assert.equal(api.vms[0].state,'running');
  v=await up.choose(2);assert.equal(v.server.say,'building');
  const plan=api.vms[1].asked;
  assert.deepEqual([plan.template_id,plan.post_install_script_id],[7,55]);assert.match(plan.ssh_keys[0],/^ssh-ed25519 \S+ ahi$/);
  const mine=JSON.parse(await fs.readFile(up.keyFile,'utf8')),script=api.scripts.get(55);
  assert.ok(script.includes(hash(mine.secret))&&!script.includes(mine.secret)&&!script.includes(mine.key),'the script holds the fingerprint only');
  if(process.platform!=='win32')assert.equal((await fs.stat(up.keyFile)).mode&0o77,0); // Windows has no such bits; there the file is in the owner's own profile
  await up.go('ais');
  const f=await far(hash(mine.secret));n.net.port=f.port;
  await until('linked',()=>up.view().server.linked&&!up.view().server.hasToken);
  assert.equal(f.service.state.root,path.join(await fs.realpath(f.home),'AHI'),'inside the folder of a user called ahi, not on top of it');
  assert.equal(api.scripts.size,0,'the script is gone from the account');
  assert.equal(f.service.state.owner,'Dana');assert.ok(f.service.state.folderReady);
  // Codex alone is enough, and it is the main one.
  v=await up.check('codex');assert.equal(v.ais.find(a=>a.id==='codex').step,null,'the answer is how things are after it, not during');
  assert.deepEqual([v.ais.find(a=>a.id==='codex').main,v.canFinish],[true,true]);
  await assert.rejects(up.connect('gemini'),/Gemini/);
  up.prompts={codex:{running:true,text:'open https://auth.openai.com/codex/device or https://openai.com.evil.example/x'}};
  await up.link('https://auth.openai.com/codex/device');assert.equal(n.pages.at(-1),'https://auth.openai.com/codex/device');
  for(const bad of ['https://openai.com.evil.example/x','https://auth.openai.com/other','javascript:alert(1)'])await assert.rejects(up.link(bad),undefined,bad);
  v=await up.finish();assert.deepEqual([v.screen,v.finished],['ready',true]);
  assert.equal(f.service.freshToken,undefined);assert.ok(!JSON.stringify(v).includes('owner-key'));
  Child.asked.length=0;await up.open();assert.equal(n.pages.at(-1),`https://${HOST}/?pair=ABCD-EFGH`);await up.forPhone().catch(()=>{});
  assert.deepEqual(Child.asked,[true,false],'the browser gets a code of its own kind, the phone the usual one');
  assert.deepEqual(f.heard,[],'the port was not asked: whoever sits on it learns nothing');
  // A server that has been taken over cannot send this computer anywhere but to its own address.
  const step=f.agent.step.bind(f.agent),before=n.pages.length;
  f.agent.step=async(name,arg)=>name==='code'?{url:'file:///etc/passwd',code:'ABCD-EFGH'}:step(name,arg);
  await up.open();assert.deepEqual(n.pages.slice(before),[`https://${HOST}/?pair=ABCD-EFGH`]);
  for(const code of [undefined,'','x@evil.example/','A&next=1',{}]){f.agent.step=async()=>({url:'https://evil.example/',code});await assert.rejects(up.open());await assert.rejects(up.forPhone());}
  assert.equal(n.pages.length,before+1);f.agent.step=step;
  for(const file of [...await files(n.dir),...await files(f.dir)])assert.ok(!(await fs.readFile(file,'utf8')).includes(TOKEN),file);
  assert.ok(api.calls.every(c=>!/recreate|DELETE \/virtual|POST \/virtual-machines$/.test(c)));
  up.stop();await f.close();
});

test('closed midway: the next start goes on without the token, and another app cannot take the server',async()=>{
  const api=hostinger([vm(2)]),n=await near(api);let up=await n.make();
  await up.you({owner:'Dana'});await up.token(TOKEN);await up.choose(2);up.stop();
  const mine=JSON.parse(await fs.readFile(up.keyFile,'utf8')),f=await far(hash(mine.secret));
  const claim=(body,headers={})=>reach(f.port,`https://${HOST}/ahi-setup/claim`,{method:'POST',headers:{'Content-Type':'application/json','X-AHI-Setup':'1',...headers},body:JSON.stringify(body)}).then(async r=>[r.status,(await r.json()).code]);
  const other='o'.repeat(43);
  assert.deepEqual(await claim({secret:other,key:other}),[403,'not-yours']);
  assert.deepEqual(await claim({secret:mine.secret,key:other},{Origin:'https://evil.example'}),[400,'not-an-app']);
  const real=f.service.prepareFolder;f.service.prepareFolder=async()=>{f.service.prepareFolder=real;throw Error('The disk is full.');}; // the first try fails there
  await fs.writeFile(path.join(f.home,'in the way'),'');
  n.net.port=f.port;up=await n.make();const said=[],say=up.say.bind(up);up.say=(k,m)=>{said.push([k,m?.detail]);return say(k,m);};await until('linked',()=>up.view().server.linked);
  assert.deepEqual(said[0],['server-trouble','The disk is full.'],'what the server says is shown, and it is tried again');
  assert.equal(up.view().server.hasToken,false);
  assert.deepEqual(await claim({secret:mine.secret,key:other}),[409,'taken'],'the secret is spent');
  assert.deepEqual(await claim({secret:mine.secret,key:mine.key}),[200,undefined],'the same app, its answer lost, is told yes again');
  const step=(headers,body='{"step":"state"}',host=HOST)=>reach(f.port,`https://${host}/ahi-setup/step`,{method:'POST',headers:{'Content-Type':'application/json','X-AHI-Setup':'1',...headers},body}).then(r=>r.status);
  assert.deepEqual([await step({}),await step({Authorization:`Bearer ${other}`}),await step({Authorization:`Bearer ${mine.key}`}),await step({Authorization:`Bearer ${mine.key}`},'{"step":"complete"}'),await step({Authorization:`Bearer ${mine.key}`},'{"step":"state"}','elsewhere.example')],[401,401,200,404,421]);
  up.stop();await f.close();
});

test('each thing that can go wrong is said, and nothing is set up twice',async()=>{
  const say=async(vms,o,go=async()=>{})=>{const api=hostinger(vms,o),n=await near(api),up=await n.make();await up.you({owner:'Dana'});await up.token(TOKEN);await go(up,api);const v=up.view();up.stop();return [v.server.say,api.calls.filter(c=>c.endsWith('/setup')).length,v];};
  assert.equal((await say([]))[0],'pay-pending');
  assert.equal((await say([vm(1,'running')]))[0],'all-used');
  assert.equal((await say([vm(2,'initial',{actions_lock:'locked'})]))[0],'pay-pending');
  assert.equal((await say([vm(2,'initial',{hostname:'shop.example.com'})],{},up=>up.choose(2)))[0],'odd-name');
  let [w,sets,v]=await say([vm(2)],{refuse:true},up=>up.choose(2));
  assert.deepEqual([w,sets,v.server.asked],['hosting-refused',1,false]);assert.ok(!v.server.detail.includes(TOKEN));
  [w,sets]=await say([vm(2)],{lose:true},async up=>{await up.choose(2);await up.choose(2);await up.look();});
  assert.deepEqual([w,sets],['building',1],'an answer that was lost is not asked for again');
  const api=hostinger([vm(2)]),n=await near(api),up=await n.make();
  assert.equal((await up.token('wrong-token-0123456789')).server.say,'token-refused');assert.equal(up.view().server.hasToken,false);
  assert.equal((await up.token('no')).server.say,'token-shape');
  // Not ours after all: said on the screen where another place can be chosen, and leaving it touches nothing there.
  const api2=hostinger([vm(2)]),n2=await near(api2),up2=await n2.make();await up2.you({owner:'Dana'});await up2.token(TOKEN);await up2.choose(2);await up2.go('ais');
  const f=await far('c'.repeat(64));n2.net.port=f.port;await until('refused',()=>up2.view().server.say==='not-yours');
  assert.equal(up2.view().screen,'where');const before=api2.calls.length;v=await up2.invoke('start-over');
  assert.deepEqual([v.server,v.where.chosen,v.screen,api2.calls.length],[null,null,'where',before]);
  assert.equal((await up2.here()).where.chosen,'computer');up2.stop();await f.close();
  const none=await near(api,{repo:false}),bare=await none.make();
  assert.equal(bare.view().where.serverOffered,false,'a build with no release behind it offers no server');await assert.rejects(bare.token(TOKEN));
});

test('starting over never costs the owner the key to a server that was asked for',async()=>{
  const api=hostinger([vm(2)],{lose:true}),n=await near(api),up=await n.make(),kept=path.join(n.dir,'setup');
  await up.you({owner:'Dana'});await up.token(TOKEN);await up.choose(2);
  const first=JSON.parse(await fs.readFile(up.keyFile,'utf8'));
  await fs.mkdir(path.join(kept,'server-key-2.json','full'),{recursive:true}); // whatever stands in the way in that folder
  await up.startOver();api.vms[0]=vm(2);await up.token(TOKEN);await up.choose(2);
  const second=JSON.parse(await fs.readFile(up.keyFile,'utf8'));assert.notEqual(first.secret,second.secret);
  const held=(await Promise.all((await files(kept)).map(f=>fs.readFile(f,'utf8')))).join('\n');
  for(const m of [first,second])assert.ok(held.includes(m.secret)&&held.includes(m.key)&&held.includes(JSON.stringify(m.ssh.private)));
  up.stop();
});

test('with servers switched off, one begun earlier is left waiting: nothing is asked of it, and its key stays',async()=>{
  const api=hostinger([vm(2)]),n=await near(api);let up=await n.make();
  await up.you({owner:'Dana'});await up.token(TOKEN);await up.go('where');await up.choose(2);const file=up.keyFile,mine=JSON.parse(await fs.readFile(file,'utf8'));up.stop();
  const f=await far(hash(mine.secret));n.net.port=f.port;const asked=[],handle=f.agent.handle.bind(f.agent);f.agent.handle=(q,r)=>{asked.push(q.url);return handle(q,r);};
  up=await n.make({offered:false});await new Promise(r=>setTimeout(r,150));
  assert.deepEqual([asked,up.view().server.say,f.agent.owner],[[],'paused',null]);
  const {draw}=(globalThis.AHI_I18N=require('../ui/i18n.js'),require('../ui/signup.js'));assert.match(draw(up.view()),/data-do="start-over"/);
  up.stop();up=await n.make();await until('linked',()=>up.view().server.linked);up.stop(); // on again: it goes on
  up=await n.make({offered:false});const seenSoFar=asked.length;
  await assert.rejects(up.connect('claude'));await assert.rejects(up.open());assert.equal(asked.length,seenSoFar);
  await up.startOver();assert.equal((await up.here()).where.chosen,'computer');assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),mine);
  up.stop();await f.close();
});

test('closed while choosing a server: the next start asks for the key again, not for a choice it cannot make',async()=>{
  const n=await near(hostinger([vm(2),vm(3)]));let up=await n.make();await up.you({owner:'Dana'});await up.token(TOKEN);await up.go('where');assert.equal(up.view().server.choose.length,2);up.stop();
  up=await n.make();const v=up.view(),{draw}=(globalThis.AHI_I18N=require('../ui/i18n.js'),require('../ui/signup.js'));
  assert.deepEqual([v.server.say,v.server.choose],['token-again',[]]);assert.match(draw(v),/id="su-token"/);
  assert.equal((await up.token(TOKEN)).server.choose.length,2);up.stop();
});

test('strangers knocking at a new server do not keep its owner out',async()=>{
  const secret='s'.repeat(43),f=await far(hash(secret)),knock=body=>reach(f.port,`https://${HOST}/ahi-setup/claim`,{method:'POST',headers:{'Content-Type':'application/json','X-AHI-Setup':'1'},body:JSON.stringify(body)}).then(r=>r.status);
  const wrong=[];for(let i=0;i<40;i++)wrong.push(await knock({secret:'w'.repeat(43),key:'k'.repeat(43)}));
  assert.deepEqual([wrong[0],wrong.at(-1)],[403,429]);
  assert.equal(await knock({secret,key:'k'.repeat(43)}),200);await f.close();
});

test('this computer: a folder of its own is chosen, and one with things in it is left alone',async()=>{
  const n=await near(hostinger([])),up=await n.make();await up.you({owner:'Dana',language:'he'});
  await fs.mkdir(path.join(n.home,'AHI'));await fs.writeFile(path.join(n.home,'AHI','mine.txt'),'mine');
  await assert.rejects(up.here());assert.equal(await fs.readFile(path.join(n.home,'AHI','mine.txt'),'utf8'),'mine');assert.equal(up.view().where.chosen,null);
  await fs.rm(path.join(n.home,'AHI'),{recursive:true});
  const v=await up.here();assert.deepEqual([v.where.chosen,v.folderReady,v.folder],['computer',true,path.join(await fs.realpath(n.home),'AHI')]);
  assert.equal(up.s.main,null);
});

test('the server script is whole, carries nothing it should not, and refuses anything odd',()=>{
  const ok={host:HOST,claim:'b'.repeat(64),app:{version:'0.3.0',sha256:SHA,url:'https://github.com/someone/ahi/releases/download/v0.3.0/AHI-Setup-0.3.0-linux-x86_64.AppImage'}};
  const s=serverScript(ok);assert.ok(Buffer.byteLength(s)<48*1024);
  if(process.platform!=='win32')assert.equal(spawnSync('bash',['-n'],{input:s}).status,0); // Windows' own "bash" is not one
  for(const bad of [{host:'evil.example'},{host:`${HOST}\nx`},{claim:"'; rm"},{app:{...ok.app,url:'https://github.com.evil.example/x.AppImage'}},{app:{...ok.app,url:'https://github.com/a/b/releases/download/v1/x.AppImage; id'}},{app:{...ok.app,sha256:'short'}},{app:{...ok.app,version:'../x'}}])assert.throws(()=>serverScript({...ok,...bad}));
  assert.equal(caddyfile(HOST).match(/header_up CF-Connecting-IP \{remote_host\}/g).length,2,'who is asking is said by the web server, not by the asker');
});

test('the SSH key is one ssh itself accepts',async t=>{
  const dir=await tmp('ssh'),k=sshKey(),file=path.join(dir,'key');await atomic(file,k.private);
  // Windows: ssh refuses a key that others can read, and this checkout's folder lets them. The app keeps its own in the owner's profile (main.cjs), which does not.
  if(process.platform==='win32')assert.ok(await ownOnly(run,file,dir,'F'));
  let out;try{out=execFileSync('ssh-keygen',['-y','-f',file],{encoding:'utf8',stdio:['ignore','pipe','pipe']});}catch(e){if(e.code==='ENOENT')return t.skip('no ssh-keygen here');throw e;}
  assert.equal(out.trim().split(' ').slice(0,2).join(' '),k.public.split(' ').slice(0,2).join(' '));
});

test('an official program is shown in its own words, typed to as it is, and forgotten when it ends',{skip:process.platform!=='linux'},async()=>{
  assert.equal(plain('\x1b]8;;https://a.example/x\x07\x1b[94mhttps://a.example/x\x1b[39m\x1b]8;;\x07\r\nold\rnew\r\n'),'https://a.example/x\nnew\n');
  const home=await tmp('prompt'),p=new OfficialPrompt({command:'/bin/sh',args:['-c','printf "Paste code here > "; read a; [ "$a" = "it\'s me" ] && echo yes; sleep 5'],home});opened.push(()=>p.stop());
  await until('the question',()=>p.view().text.includes('Paste code here >'));
  assert.throws(()=>p.type('\x00'));p.type("it's me\n");
  await until('the answer',()=>/yes/.test(p.view().text));
  p.stop();await until('over',()=>!p.view().running);assert.equal(p.view().text,'');
  assert.deepEqual((await files(home)),[],'nothing of it was written down');
  const q=new OfficialPrompt({command:'/bin/sh',args:['-c','echo no such account; exit 1'],home});await until('it ended',()=>!q.view().running);
  assert.match(q.view().text,/no such account/,'one that ends by itself says why');q.stop();assert.equal(q.view().text,'');
  const z=new OfficialPrompt({command:'/bin/sh',args:['-c','echo CODE-1234'],home,forgetMs:150});await until('it ended',()=>!z.view().running);
  assert.match(z.view().text,/CODE-1234/);await until('it is forgotten',()=>z.view().text==='');
});

test('what a server\'s program shows is forgotten on this computer too: after it ended, when the line is lost, and when the app closes',async()=>{
  const words=id=>JSON.stringify(id.view()).includes('CODE-1234'),begun=async()=>{const u=await (await near(hostinger([]))).make({forgetMs:200});u.state.where='server';u.state.server={asked:true,linked:true};return u;},wait=ms=>new Promise(r=>setTimeout(r,ms));
  const up=await begun();let line=true;
  up.there=async()=>{if(!line)throw Error('away');return {running:true,text:'CODE-1234'};};up.hold('codex',await up.there());
  for(let i=0;i<8;i++){await wait(50);await up.prompt('codex');}
  assert.ok(words(up),'held as long as the server still says it');
  line=false;await assert.rejects(up.prompt('codex'));assert.ok(words(up),'a short break loses nothing');
  await until('forgotten without the line',()=>!words(up));
  assert.ok(!JSON.stringify(await up.prompt('codex')).includes('CODE-1234'),'and the next look takes it off the screen');
  up.hold('codex',{running:false,text:'CODE-1234'});assert.ok(words(up));await until('forgotten after it ended',()=>!up.prompts);
  up.hold('codex',{running:true,text:'CODE-1234'});up.stop();assert.ok(!words(up),'closing leaves nothing behind');
  up.hold('codex',{running:true,text:'CODE-1234'});assert.ok(!words(up),'nor does an answer that comes after it');
});

test('a sign-up saved before each server had a key file of its own goes on with the one it has',async()=>{
  const api=hostinger([vm(2)]),n=await near(api);let up=await n.make();
  await up.you({owner:'Dana'});await up.token(TOKEN);await up.go('where');await up.choose(2);const mine=JSON.parse(await fs.readFile(up.keyFile,'utf8')),kept=path.join(n.dir,'setup');up.stop();
  await fs.rename(up.keyFile,path.join(kept,'server-key.json'));const was=JSON.parse(await fs.readFile(path.join(kept,'signup.json'),'utf8'));delete was.server.keys;await fs.writeFile(path.join(kept,'signup.json'),JSON.stringify(was));
  const f=await far(hash(mine.secret));n.net.port=f.port;up=await n.make();
  await until('linked',()=>up.view().server.linked);assert.equal((await up.check('codex')).canFinish,true,'with that very key');
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(kept,'server-key.json'),'utf8')),mine,'left where it was');
  up.stop();await f.close();
});

test('whatever the server step can end in has words, in both languages, and every screen draws in both',async()=>{
  const src=await fs.readFile(path.join(__dirname,'../src/signup.cjs'),'utf8'),{STRINGS}=require('../ui/i18n.js');
  const codes=new Set([...src.matchAll(/say\('([\w-]+)'/g)].map(m=>m[1]));
  for(const x of ['hosting-busy','hosting-refused','not-new','hosting-unreachable','pay-pending','all-used','slow','taken','not-yours','paused'])codes.add(x);
  codes.delete('choose');assert.ok(codes.size>15);
  for(const c of codes)for(const l of ['en','he'])assert.ok(STRINGS[l][`signup.say.${c}`],`${l} ${c}`);
  globalThis.AHI_I18N=require('../ui/i18n.js');const {draw}=require('../ui/signup.js'),n=await near(hostinger([])),up=await n.make();await up.you({owner:'<b>Dana</b>'});
  for(const language of ['en','he'])for(const screen of ['you','where','ais','ready'])for(const server of [null,{say:'building',asked:true,name:HOST,choose:[]},{say:'choose',name:HOST,choose:[{id:1,name:HOST,plan:'KVM 1'}]}]){
    const v=up.view(),html=draw({...v,language,screen,server:server&&{...server,hasToken:true},where:{...v.where,chosen:server?'server':'computer',serverOffered:true}});
    assert.ok(!/signup\.|undefined|NaN|\{\w+\}|<b>Dana/.test(html),`${language} ${screen}: ${/.{30}(signup\.|undefined|NaN|\{\w+\}).{20}/.exec(html)?.[0]}`);
  }
});

/* ── What a new install opens with ── */
const {STRINGS}=require('../ui/i18n.js');
/** Setup as the desktop app starts it, in a home of its own; every program answers as a signed-in one would. */
async function desktop(dir,more={}){
  const home=path.join(dir,'user');await fs.mkdir(home,{recursive:true});
  const s=new SetupService({dataDir:path.join(dir,'setup'),chooseFolder:async()=>home,openExternal:async()=>{},signUp:true,vaultHome:home,ahi:{serverDir:dir,seed:dir,port:1},
    runner:async(_c,args)=>({code:0,out:args.includes('status')?'{"loggedIn":true}':'AHI_READY',err:''}),...more});
  await s.init();if(s.signUp)s.signUp.home=home;return s;
}
/** A finish without the server's own files: what is kept of the answers, as writeFinish has it. */
const quick=s=>{s.writeFinish=async()=>{s.state.completed=s.state.everCompleted=true;return s.save();};return s;};

test('a new install opens with the four screens, with a server on offer; Setup on a server never does',async()=>{
  const config=require('../src/signup-config.cjs');assert.deepEqual([config.on,config.serverOffered,config.hostinger.price,config.hostinger.discount,config.hostinger.affiliate],[true,true,null,null,false]);
  assert.equal((await desktop(await tmp('new'))).snapshot().signUp,true);
  assert.equal((await desktop(await tmp('server'),{signUp:false})).snapshot().signUp,false);
  const main=await fs.readFile(path.join(__dirname,'../src/main.cjs'),'utf8');assert.match(main,/new SetupService\(\{[^\n]*signUp:true/);
  for(const f of ['headless.cjs','server-agent.cjs','server-agent-runner.cjs'])assert.ok(!/signUp:true/.test(await fs.readFile(path.join(__dirname,'../src',f),'utf8')),f);
  for(const l of ['en','he'])assert.equal(STRINGS[l]['signup.where.serverTag'],{en:'New',he:'חדש'}[l]);
  for(const l of ['en','he'])for(const [k,v] of Object.entries(STRINGS[l]))if(k.startsWith('signup.')&&k!=='signup.where.price')assert.ok(!/[$€₪]|\d+ ?%|discount|הנחה/i.test(v),`${l} ${k} names a price`);
});

test('a home of an earlier version never sees them, finished or not',async()=>{
  for(const [name,state] of Object.entries({
    finished:{root:'/x/AHI',folderReady:true,completed:true,everCompleted:true,step:'ready'},
    'finished, then changed':{root:'/x/AHI',folderReady:true,completed:false,everCompleted:true,step:'ready'},
    'half way':{root:'/x/AHI',folderReady:true,completed:false,step:'models'},
  })){
    const dir=await tmp('old');await atomic(path.join(dir,'setup','setup.json'),{version:1,id:'old',owner:'Dana',workspace:'W',selected:[],providers:{},brain:null,voice:{},remote:{stage:'later'},connections:[],language:'en',...state});
    const s=await desktop(dir),v=s.snapshot();assert.deepEqual([v.signUp,v.canSignUp,v.step],[false,false,state.step],name);
    await assert.rejects(s.invoke('sign-up'));assert.equal(s.snapshot().signUp,false,name);
    assert.ok(!(await fs.readdir(path.join(dir,'setup'))).includes('signup.json'),name);
  }
});

test('the way back to the eight steps keeps what was done, and holds after a restart',async()=>{
  const dir=await tmp('back');let s=await desktop(dir);
  await s.invoke('signup:you',{owner:'Dana',language:'he'});await s.invoke('signup:go','where');await s.invoke('signup:here');
  let v=await s.invoke('steps');assert.deepEqual([v.signUp,v.canSignUp,v.owner,v.folderReady,v.language],[false,false,'Dana',true,'he']);
  s=await desktop(dir);assert.equal(s.snapshot().signUp,false);assert.equal((await s.invoke('navigate','models')).step,'models');
  // Nothing made yet: one may also go the other way.
  const other=await tmp('forth');s=await desktop(other);v=await s.invoke('steps');assert.deepEqual([v.signUp,v.canSignUp],[false,true]);
  s=await desktop(other);assert.equal(s.snapshot().signUp,false);v=await s.invoke('sign-up');assert.equal(v.signUp,true);assert.equal((await desktop(other)).snapshot().signUp,true);
  // A server that is being made is not lost sight of.
  s.signUp.state.server={asked:true,say:'building',host:HOST};await assert.rejects(s.invoke('steps'),/server/i);assert.equal(s.snapshot().signUp,true);
});

test('finished here in the four screens: what comes later is in the eight steps, also after an answer was changed',async()=>{
  const dir=await tmp('after');let s=quick(await desktop(dir));
  await s.invoke('signup:you',{owner:'Dana'});await s.invoke('signup:here');await s.invoke('signup:go','ais');await s.invoke('signup:check','codex');
  const v=await s.invoke('signup:finish');assert.deepEqual([v.screen,v.finished],['ready',true]);
  assert.equal(s.snapshot().signUp,false,'Setup opened again shows its steps');
  s=await desktop(dir);assert.deepEqual([s.snapshot().signUp,s.state.completed],[false,true]);
  await s.invoke('patch',{owner:'Dana B'});s=await desktop(dir);assert.deepEqual([s.snapshot().signUp,s.state.completed],[false,false]);
});

test('closed midway on this computer: every screen is where it was',async()=>{
  const dir=await tmp('midway');let s=quick(await desktop(dir));
  const again=async()=>{s=quick(await desktop(dir));return s.invoke('signup:load');};
  await s.invoke('signup:you',{owner:'Dana',language:'he'});await s.invoke('signup:go','where');assert.deepEqual([(await again()).screen,s.state.owner,s.language],['where','Dana','he']);
  await s.invoke('signup:here');await s.invoke('signup:go','ais');let v=await again();assert.deepEqual([v.screen,v.where.chosen,v.folderReady],['ais','computer',true]);
  await s.invoke('signup:check','claude');v=await again();assert.deepEqual([v.screen,v.canFinish],['ais',true]);
});

test('two saves at once: one after the other, so the later one is what stays, and one that fails holds up nothing',async()=>{
  const n=await near(hostinger([])),up=await n.make(),real=fs.rename;await up.you({owner:'Dana'});let first=true;
  fs.rename=async(...a)=>{if(first){first=false;await new Promise(r=>setTimeout(r,80));}return real(...a);};
  try{
    const early=up.go('where');await new Promise(r=>setTimeout(r,40));await Promise.all([early,up.go('you')]);
    assert.equal(JSON.parse(await fs.readFile(up.file,'utf8')).screen,'you');
    fs.rename=async(...a)=>{fs.rename=real;throw Object.assign(Error('full'),{code:'ENOSPC'});};
    const [bad,good]=await Promise.allSettled([up.go('where'),up.go('where')]);assert.deepEqual([bad.reason?.code,good.status],['ENOSPC','fulfilled']);
    assert.equal(JSON.parse(await fs.readFile(up.file,'utf8')).screen,'where');
  }finally{fs.rename=real;}
});

test('Windows: a file another program has for a moment is tried again, not lost; one it keeps is said, with nothing left behind',async()=>{
  const dir=await tmp('held'),file=path.join(dir,'signup.json'),real=fs.rename,os=Object.getOwnPropertyDescriptor(process,'platform');let left;
  await Promise.all(Array.from({length:8},(_,i)=>atomic(file,{i}))); // on Windows these are in each other's way
  fs.rename=async(...a)=>{if(left-->0)throw Object.assign(Error('held'),{code:['EPERM','EACCES','EBUSY'][left%3]});return real(...a);};
  const as=platform=>Object.defineProperty(process,'platform',{...os,value:platform});
  try{
    as('win32');left=5;await atomic(file,{mine:1});assert.deepEqual([JSON.parse(await fs.readFile(file,'utf8')),left],[{mine:1},-1]);
    let tries=0;fs.rename=async()=>{tries++;throw Object.assign(Error('held'),{code:'EBUSY'});};
    await assert.rejects(atomic(file,{mine:2}),{code:'EBUSY'});assert.equal(tries,9,'after 10 ms, 20, 40 and so on to 1280, and then no more');assert.deepEqual(await fs.readdir(dir),['signup.json']);
    as('linux');tries=0;await assert.rejects(atomic(file,{mine:3}),{code:'EBUSY'});assert.equal(tries,1,'elsewhere it is no passing thing');
  }finally{fs.rename=real;Object.defineProperty(process,'platform',os);}
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),{mine:1});
});

/* ── What a server can do wrong ── */
test('a name nobody knows, no certificate, slow, stopped: each is said in its own words, all is kept, and it goes on or starts again',async()=>{
  const failing=(code)=>Object.assign(new TypeError('fetch failed'),{cause:{code}});let now=1e6,wrong=failing('ECONNREFUSED');
  const api=hostinger([vm(2)]),n=await near(api),up=await n.make({now:()=>now});
  const real=up.fetcher;up.fetcher=async(u,o)=>{if(u.startsWith(`https://${HOST}/`)&&!n.net.port)throw wrong;return real(u,o);};
  const {draw}=(globalThis.AHI_I18N=require('../ui/i18n.js'),require('../ui/signup.js'));
  await up.you({owner:'Dana'});await up.token(TOKEN);await up.go('where');await up.choose(2);const file=up.keyFile,mine=await fs.readFile(file,'utf8');
  const said=async(say,after)=>{now+=after;await until(say,()=>up.view().server.say===say);const v=up.view(),html=draw(v);if(say!=='building'){assert.match(html,/data-do="look"/,say);assert.match(html,/data-do="start-over"/,say);}assert.ok(html.includes(HOST)||say!=='no-name');};
  await said('building',0);
  wrong=failing('ERR_TLS_CERT_ALTNAME_INVALID');now+=60000;await new Promise(r=>setTimeout(r,60));assert.equal(up.view().server.say,'building','a minute without a certificate is normal');
  await said('no-cert',6*60000);
  wrong=failing('EPROTO');await new Promise(r=>setTimeout(r,60));assert.equal(up.view().server.say,'no-cert');
  wrong=failing('ECONNREFUSED');await said('building',0);
  wrong=failing('ENOTFOUND');await new Promise(r=>setTimeout(r,60));assert.equal(up.view().server.say,'building','at first no name is normal');
  await said('no-name',20*60000);wrong=failing('ETIMEDOUT');await said('slow',0);
  api.vms[0].state='stopped';await said('server-error',0);api.vms[0].state='running';await said('slow',0);
  assert.equal(api.calls.filter(c=>c.endsWith('/setup')).length,1);assert.ok(api.calls.every(c=>!/recreate|DELETE \/virtual|purchase|order|billing/i.test(c)));
  assert.equal(await fs.readFile(file,'utf8'),mine);
  // Looked at again when asked, with the key or, after a restart, without it: the words stay about the server.
  up.stop();const later=await n.make({now:()=>now});const v=await later.look();assert.notEqual(v.server.say,'token-again');assert.equal(v.server.asked,true);
  const f=await far(hash(JSON.parse(mine).secret));n.net.port=f.port;await later.look();await until('linked',()=>later.view().server.linked);later.stop();await f.close();
});

test('a server that is linked and then no longer answers can be left: nothing at Hostinger is touched, its key and address stay',async()=>{
  const api=hostinger([vm(2)]),n=await near(api),up=await n.make(),{draw}=(globalThis.AHI_I18N=require('../ui/i18n.js'),require('../ui/signup.js'));
  await up.you({owner:'Dana'});await up.token(TOKEN);await up.go('where');await up.choose(2);const file=up.keyFile,mine=await fs.readFile(file,'utf8');
  const f=await far(hash(JSON.parse(mine).secret));n.net.port=f.port;await until('linked',()=>up.view().server.linked&&!up.view().server.hasToken);await up.go('ais');
  assert.doesNotMatch(draw(up.view()),/start-over/);await up.startOver();assert.equal(up.view().server.linked,true,'one that answers is not left');
  await f.close();n.net.port=null;const calls=api.calls.length;
  await assert.rejects(up.check('codex'));assert.equal(up.view().server.say,'lost');
  for(const screen of ['ais','where']){await up.go(screen);const page=draw(up.view());assert.match(page,/data-do="start-over"/,screen);assert.match(page,/data-do="look"/,screen);assert.ok(page.includes(HOST),screen);}
  // Setup opened again finds the same; a server that knows it again cannot be left any more.
  up.stop();const again=await n.make();assert.equal(again.view().server.say,'lost');
  const back=await far(hash(JSON.parse(mine).secret));n.net.port=back.port;await again.look();assert.equal(again.view().server.say,'lost','one that no longer knows this computer');
  await back.agent.take(JSON.parse(mine));await again.look();assert.equal(again.view().server.say,'linked');await again.startOver();assert.equal(again.view().server.linked,true);
  await back.close();n.net.port=null;await again.look();
  const v=await again.startOver();assert.deepEqual([v.screen,v.server,v.where.chosen],['where',null,null]);
  assert.equal(await fs.readFile(file,'utf8'),mine);assert.equal(JSON.parse(mine).host,HOST);assert.equal(api.calls.length,calls);
  assert.equal((await again.here()).where.chosen,'computer');again.stop();
});

test('an AI that takes too long to put on the server: the server says so itself while it is still listened to, and is not called lost',async()=>{
  const api=hostinger([vm(2)]),n=await near(api),up=await n.make();
  await up.you({owner:'Dana'});await up.token(TOKEN);await up.go('where');await up.choose(2);
  const f=await far(hash(JSON.parse(await fs.readFile(up.keyFile,'utf8')).secret));n.net.port=f.port;await until('linked',()=>up.view().server.linked&&!up.view().server.hasToken);await up.go('ais');
  // What the program that installs it is really given, and what it answers when that time is over.
  delete f.service.installTool;let given;f.service.runner=async(_c,_a,o)=>{given=o.timeout;return {code:-1,out:'',err:'Operation timed out.'};};f.service.npmCli='npm';
  await assert.rejects(up.connect('codex'),/could not be installed/);
  assert.ok(given<=280000,`${given}: a request here ends by itself after 300 seconds`);assert.equal(up.view().server.say,'linked');
  up.stop();await f.close();
});

test('a try to set up the server that fails leaves nothing of itself on the disk',{skip:process.platform!=='linux'},async()=>{
  const {execFileSync}=require('node:child_process'),dir=await tmp('tries'),s=serverScript({host:HOST,claim:'b'.repeat(64),app:{version:'0.3.0',sha256:SHA,url:'https://github.com/someone/ahi/releases/download/v0.3.0/AHI-Setup-0.3.0-linux-x86_64.AppImage'}});
  const from=s.indexOf('# One try leaves nothing'),part=s.slice(from,s.indexOf('chown root:ahi',from)).replaceAll('/opt/ahi',dir);assert.ok(from>0);
  await fs.mkdir(path.join(dir,'new.abc123'));await fs.writeFile(path.join(dir,'browser-parts'),'');
  const run=again=>execFileSync('/bin/bash',['-c',`set -Eeuo pipefail\nagain(){ ${again}; }\n${part}`],{stdio:'pipe'});
  assert.throws(()=>run('return 1'),undefined,'the download failed');assert.throws(()=>run('echo not-it > "$work/ahi.AppImage"'),undefined,'it is not the released one');
  assert.deepEqual(await fs.readdir(dir),['browser-parts']);
});

test('two looks at once leave one watcher',async()=>{
  const n=await near(hostinger([vm(2)])),up=await n.make({pollMs:30});let asked=0;const real=up.fetcher;up.fetcher=(u,o)=>{if(u.includes('/hello'))asked++;return real(u,o);};
  await up.you({owner:'Dana'});await up.token(TOKEN);await up.choose(2);for(let i=0;i<20;i++)await up.look();
  await new Promise(r=>setTimeout(r,60));asked=0;await new Promise(r=>setTimeout(r,300));assert.ok(asked<=12,`${asked}`);up.stop();
});

/* ── The key to the owner's accounts ── */
test('Setup makes the key once, whole and for the owner alone; one that is there is never replaced',{skip:process.platform==='win32'},async()=>{
  const {keyFor,place}=require('../src/vault-key.cjs');let home=await tmp('key');
  const made=await Promise.all(Array.from({length:8},()=>keyFor({home}))),file=place(home);assert.deepEqual([...new Set(made)],[file]);
  const key=await fs.readFile(file,'utf8');assert.match(key,/^[0-9a-f]{64}\n$/);
  assert.deepEqual([(await fs.stat(file)).mode&0o777,(await fs.stat(path.dirname(file))).mode&0o777,(await fs.readdir(path.dirname(file))).length],[0o600,0o700,1]);
  await keyFor({home});assert.equal(await fs.readFile(file,'utf8'),key);
  for(const [what,mode] of [['not a key',0o600],[key,0o644],['',0o600]]){home=await tmp('odd-key');await fs.mkdir(path.dirname(place(home)),{recursive:true});await fs.writeFile(place(home),what,{mode});assert.equal(await keyFor({home}),null);assert.equal(await fs.readFile(place(home),'utf8'),what,'left as it was');}
});

test('the key is made for a new home only, is told to the server by its place, and is in nothing a screen or a log gets',{skip:process.platform==='win32'},async()=>{
  const runtime=require('../src/ahi-runtime.cjs'),was=runtime.install;runtime.install=async()=>({token:null});
  try{
    const dir=await tmp('vault');let s=await desktop(dir);await s.invoke('signup:you',{owner:'Dana'});await s.invoke('signup:here');await s.invoke('signup:check','codex');const v=await s.invoke('signup:finish');
    const file=s.state.vaultKey,key=(await fs.readFile(file,'utf8')).trim();assert.ok(file.startsWith(path.join(dir,'user','.config')),'outside the AHI folder');
    assert.equal(v.vaultKey,true);
    for(const f of await files(dir))if(f!==file)assert.ok(!(await fs.readFile(f,'utf8')).includes(key),f);
    assert.ok(!JSON.stringify([v,s.snapshot()]).includes(key));
    const env=runtime.serverEnv({managed:'/h/AHI_OS',root:'/h',vaultKey:file});assert.equal(env.VAULT_KEY_FILE,file);
    assert.equal(runtime.serverEnv({managed:'/h/AHI_OS',root:'/h',vaultKey:file,settings:{VAULT_KEY_FILE:'/mine'}}).VAULT_KEY_FILE,'/mine','the owner\'s own setting stays');
    assert.ok(!('VAULT_KEY_FILE' in runtime.serverEnv({managed:'/h/AHI_OS',root:'/h'})));
    // The owner's copy: where they say, or not at all.
    const copy=path.join(dir,'stick.txt');assert.deepEqual((await s.saveVaultKey()).saved,false);
    s.saveAs=async()=>copy;assert.equal((await s.invoke('vault-copy')).saved,true);assert.equal((await fs.readFile(copy,'utf8')).trim(),key);assert.equal((await fs.stat(copy)).mode&0o777,0o600);
    s.saveAs=async()=>path.join(dir,'no','such','folder.txt');await assert.rejects(s.invoke('vault-copy'),e=>!e.message.includes(key));
    // A home that was used before gets none: a new key would hide that the old one is lost.
    const used=await tmp('used');s=await desktop(used);await s.invoke('signup:you',{owner:'Dana'});await s.invoke('signup:here');s.state.everCompleted=true;await s.invoke('signup:check','codex');await s.invoke('signup:finish');
    assert.equal(s.state.vaultKey,undefined);assert.ok(!(await files(path.join(used,'user'))).some(f=>f.endsWith('vault.key')));
  }finally{runtime.install=was;}
});

test('a key that could not be made is said, stays owed to this home, and is made at the next try',{skip:process.platform==='win32'},async()=>{
  const runtime=require('../src/ahi-runtime.cjs'),was=runtime.install;runtime.install=async()=>({token:null});
  const {draw}=(globalThis.AHI_I18N=require('../ui/i18n.js'),require('../ui/signup.js'));
  try{
    const dir=await tmp('owed');let s=await desktop(dir);await fs.writeFile(path.join(dir,'user','.config'),'in the way'); // no folder can be made there
    await s.invoke('signup:you',{owner:'Dana'});await s.invoke('signup:here');await s.invoke('signup:check','codex');let v=await s.invoke('signup:finish');
    assert.deepEqual([v.screen,v.finished,v.vaultKey,v.vaultKeyOwed],['ready',true,false,true]);assert.match(draw(v),/could not be made[\s\S]*data-do="vault-retry"/);
    await assert.rejects(s.invoke('signup:vault-retry'),/still not/);assert.equal(await fs.readFile(path.join(dir,'user','.config'),'utf8'),'in the way');
    // Setup opened again still owes it: this home is not one that lost its key.
    s=await desktop(dir);assert.equal(s.snapshot().vaultKeyOwed,true);
    await fs.unlink(path.join(dir,'user','.config'));let stopped=0;s.stopAhi=async()=>{stopped++;s.ahiChild=null;};s.openHome=async()=>{stopped+=10;s.ahiChild={};return 'x';};s.ahiChild={};
    v=await s.invoke('vault-retry');assert.ok(v.vaultKey);assert.equal(v.vaultKeyOwed,undefined);assert.equal(stopped,11,'AHI reads it when it starts');
    const key=await fs.readFile(v.vaultKey,'utf8');await s.invoke('vault-retry');assert.equal(await fs.readFile(v.vaultKey,'utf8'),key);assert.equal(stopped,11);
  }finally{runtime.install=was;}
});

test('the owed key outlives a stop before the end of Finish, a save that fails and a start that fails',{skip:process.platform==='win32'},async()=>{
  const runtime=require('../src/ahi-runtime.cjs'),was=runtime.install;
  runtime.install=async({managed,finished})=>{await fs.mkdir(path.dirname(runtime.finishedFile(managed)),{recursive:true});await fs.writeFile(runtime.finishedFile(managed),JSON.stringify(finished));return {token:null};};
  const {draw}=(globalThis.AHI_I18N=require('../ui/i18n.js'),require('../ui/signup.js'));
  try{
    const dir=await tmp('owed2'),block=path.join(dir,'user','.config');let s=await desktop(dir);await fs.writeFile(block,'in the way');
    await s.invoke('signup:you',{owner:'Dana'});await s.invoke('signup:here');const seen=await s.invoke('signup:check','codex');
    // Setup stops between the handoff and its own last word.
    const save=s.save;s.save=function(){if(this.state.completed)throw Error('stopped');return save.call(this);};
    await assert.rejects(s.invoke('signup:finish'),/stopped/);
    s=await desktop(dir);assert.deepEqual([s.state.completed,s.snapshot().vaultKeyOwed],[true,true],'finished, by its record, and the key still owed');
    // The key is made and cannot be written into setup.json: it can be tried again, and it is the same key.
    await fs.unlink(block);const full=()=>{throw Error('disk full');};let starts=0;s.stopAhi=async()=>{s.ahiChild=null;};s.openHome=async()=>{starts++;s.ahiChild={};return 'x';};
    s.save=full;await assert.rejects(s.invoke('vault-retry'),/disk full/);delete s.save;assert.equal(starts,0);assert.equal(s.snapshot().vaultKeyOwed,true);
    const key=await fs.readFile(s.state.vaultKey,'utf8');
    // The server does not start: still owed, and said for what it is.
    const open=s.openHome;s.openHome=async()=>{throw Error('no start');};await assert.rejects(s.invoke('vault-retry'),/no start/);
    let v=s.snapshot();assert.ok(v.vaultKey&&v.vaultKeyOwed);assert.match(draw({...seen,screen:'ready',finished:true,vaultKey:true,vaultKeyOwed:true}),/has not started with it yet[\s\S]*data-do="vault-retry"/);
    s.openHome=open;v=await s.invoke('vault-retry');assert.deepEqual([v.vaultKeyOwed,starts,await fs.readFile(v.vaultKey,'utf8')],[undefined,1,key]);
    s=await desktop(dir);assert.deepEqual([s.state.vaultKeyOwed,!!s.state.vaultKey],[undefined,true]);
  }finally{runtime.install=was;}
});

test('a copy of the key is only ever a new file, and a place that cannot keep it private is said',{skip:process.platform==='win32'},async()=>{
  const {copyTo}=require('../src/vault-key.cjs'),dir=await tmp('copies'),file=path.join(dir,'other key.txt'),key='a'.repeat(64);
  await fs.writeFile(file,'the only copy of another one');await assert.rejects(copyTo(key,file),{code:'EEXIST'});assert.equal(await fs.readFile(file,'utf8'),'the only copy of another one');
  await fs.symlink(path.join(dir,'nowhere'),path.join(dir,'link'));await assert.rejects(copyTo(key,path.join(dir,'link')),{code:'EEXIST'});
  assert.equal(await copyTo(key,path.join(dir,'new.txt')),true);
  const s=await desktop(await tmp('copy-said'));s.saveAs=async()=>file;await assert.rejects(s.saveVaultKey(async()=>key),/never replaced/);
  const real=fs.stat;fs.stat=async(...a)=>{const st=await real(...a);if(String(a[0]).endsWith('stick.txt'))st.mode|=0o077;return st;};
  try{s.saveAs=async()=>path.join(dir,'stick.txt');const r=await s.saveVaultKey(async()=>key);assert.equal(r.open,true);assert.match(r.message,/only you can reach/);}finally{fs.stat=real;}
});

test('the copy of a server\'s key goes over the owner\'s own line into the file, and nowhere else',{skip:process.platform==='win32'},async()=>{
  const {keyFor}=require('../src/vault-key.cjs'),api=hostinger([vm(2)]),n=await near(api),up=await n.make();
  await up.you({owner:'Dana'});await up.token(TOKEN);await up.choose(2);const mine=JSON.parse(await fs.readFile(up.keyFile,'utf8')),f=await far(hash(mine.secret));n.net.port=f.port;await until('linked',()=>up.view().server.linked);
  await up.check('codex');const file=await keyFor({home:f.home}),key=(await fs.readFile(file,'utf8')).trim();f.service.state.vaultKey=file;
  const step=headers=>reach(f.port,`https://${HOST}/ahi-setup/step`,{method:'POST',headers:{'Content-Type':'application/json','X-AHI-Setup':'1',...headers},body:'{"step":"vault-key"}'}).then(r=>r.status);
  assert.deepEqual([await step({}),await step({Authorization:`Bearer ${'o'.repeat(43)}`})],[401,401]);
  assert.equal((await up.finish()).vaultKey,true);const copy=path.join(n.dir,'copy.txt');up.s.saveAs=async()=>copy;
  const v=await up.invoke('vault-copy');assert.equal(v.saved,true);assert.ok(!JSON.stringify(v).includes(key));assert.equal((await fs.readFile(copy,'utf8')).trim(),key);
  for(const x of await files(path.join(n.dir,'setup')))assert.ok(!(await fs.readFile(x,'utf8')).includes(key),x);
  up.stop();await f.close();
});

/* ── The browser on that server ── */
test('the server gets what its browser needs after AHI itself, by Ubuntu\'s own packages, and no wall is taken down for it',()=>{
  const {BROWSER}=require('../src/server-script.cjs'),s=serverScript({host:HOST,claim:'b'.repeat(64),app:{version:'0.3.0',sha256:SHA,url:'https://github.com/someone/ahi/releases/download/v0.3.0/AHI-Setup-0.3.0-linux-x86_64.AppImage'}});
  const inner=/cat > \/opt\/ahi\/setup\.sh <<'AHI_SETUP'\n([\s\S]*?)AHI_SETUP/.exec(s)[1],parts=/cat > \/opt\/ahi\/browser\.sh <<'AHI_SETUP'\n([\s\S]*?)AHI_SETUP/.exec(s)[1];
  if(process.platform!=='win32')for(const x of [inner,parts])assert.equal(spawnSync('bash',['-n'],{input:x}).status,0);
  assert.ok(BROWSER.includes('libnss3')&&parts.includes(BROWSER.join(' '))&&!inner.includes('libnss3')&&parts.includes('\ntouch /opt/ahi/browser-parts\n')&&inner.includes('APP_BROWSER_SETUP=/opt/ahi/browser-parts '),'a mirror without it does not hold up AHI');
  assert.ok(!/apparmor|sysctl|userns|no-sandbox|setuid|aa-/i.test(s),'Ubuntu\'s own policy stays as it is');
  assert.match(s,/NoNewPrivileges=yes/);assert.equal(s.match(/Restart=on-failure/g).length,2,'what failed is tried again, after a restart too');
  assert.ok(inner.indexOf('touch /opt/ahi/done')>inner.indexOf('ahi.service'),'done is said last');
  assert.ok(!/current \] &&/.test(inner));
});
