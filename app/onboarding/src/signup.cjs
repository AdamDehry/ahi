// The four-screen sign-up: You, Where AHI lives, Your AIs, Ready. This file knows every step and what each may do; the
// screens (ui/signup.js) only show view() and send back what was pressed.
//   On this computer it is SetupService, as before. On a server it is the same SetupService over there
//   (server-agent.cjs), asked step by step over the server's own https name.
//   Closed midway, it goes on where it was: signup.json holds where, and a server-key file of its own for each
//   server holds what only the owner's computer may know. Those are never written over, moved or deleted. The Hostinger token is in neither: it is gone when the app closes, or once the server is ours.
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {pathToFileURL}=require('node:url');
const {Hostinger,seen,plainUbuntu,nearest}=require('./hostinger.cjs');
const {serverScript,HOST}=require('./server-script.cjs');
const {atomic,exists}=require('./system.cjs');
const {providers}=require('./catalog.cjs');
const {FORGET_MS}=require('./official-prompt.cjs');
const {t}=require('../ui/i18n.js');
const SCREENS=['you','where','ais','ready'];
const RUNS=['claude','codex']; // an AI is offered once a real turn passed on it here
const BROWSER_MB=3400; // LIMITS.memoryMin in src/browser/live.ts
const SLOW_MS=25*60000,CERT_MS=5*60000; // an answer without a certificate is normal for a minute or two
const hash=v=>crypto.createHash('sha256').update(v).digest('hex'),secret=()=>crypto.randomBytes(32).toString('base64url');
class Stop extends Error{constructor(code,why){super(code);this.code=code;this.why=why;}}
/** Why a server could not be reached, as far as this computer can tell: no such name (yet), no certificate it can trust, or neither. */
function unreached(e){
  const code=String(e?.cause?.code||e?.code||'');
  return /^(ENOTFOUND|EAI_|ENODATA)/.test(code)?'no-name':/CERT|SELF_SIGNED|^EPROTO$|^ERR_SSL|^ERR_TLS|UNABLE_TO_(VERIFY|GET_ISSUER)/.test(code)?'no-cert':null;
}
/** An SSH key pair as ssh reads it: the way back in for the owner, should AHI ever not answer. */
function sshKey(){
  const {privateKey,publicKey}=crypto.generateKeyPairSync('ed25519');
  const pub=publicKey.export({format:'der',type:'spki'}).subarray(-32),seed=privateKey.export({format:'der',type:'pkcs8'}).subarray(-32);
  const str=b=>{b=Buffer.from(b);const n=Buffer.alloc(4);n.writeUInt32BE(b.length);return Buffer.concat([n,b]);};
  const blob=Buffer.concat([str('ssh-ed25519'),str(pub)]),check=crypto.randomBytes(4);
  let inner=Buffer.concat([check,check,str('ssh-ed25519'),str(pub),str(Buffer.concat([seed,pub])),str('ahi')]);
  for(let i=1;inner.length%8;i++)inner=Buffer.concat([inner,Buffer.from([i])]);
  const all=Buffer.concat([Buffer.from('openssh-key-v1\0'),str('none'),str('none'),str(''),Buffer.from([0,0,0,1]),str(blob),str(inner)]);
  return {public:`ssh-ed25519 ${blob.toString('base64')} ahi`,private:`-----BEGIN OPENSSH PRIVATE KEY-----\n${all.toString('base64').replace(/.{70}/g,'$&\n').trimEnd()}\n-----END OPENSSH PRIVATE KEY-----\n`};
}
class SignUp{
  #hosting=null; // the Hostinger client, and with it the token: this object's memory only
  constructor(service,{config=require('./signup-config.cjs'),fetcher=fetch,pollMs=5000,hosting=token=>new Hostinger(token,{fetcher}),now=Date.now,home,forgetMs=FORGET_MS}={}){Object.assign(this,{s:service,config,fetcher,pollMs,hosting,now,home,forgetMs});this.working={};}
  async init(){
    this.file=path.join(this.s.dataDir,'signup.json');
    this.state=await exists(this.file)?JSON.parse(await fs.readFile(this.file,'utf8')):{v:1,screen:'you',where:null,server:null};
    this.s.state.flow='signup';
    if(this.state.server&&!this.state.server.asked)await this.say('token-again'); // the list of servers went with the token
    this.follow(); // a server was asked for: go on watching it, with or without the token
    return this.view();
  }
  /** One after the other, each as things were when it was asked for: what is watching the server saves too. */
  async save(){const record=structuredClone(this.state);this.saveChain=(this.saveChain||Promise.resolve()).catch(()=>{}).then(()=>atomic(this.file,record));await this.saveChain;}
  get language(){return this.s.language;}
  get onServer(){return this.state.where==='server';}
  /** Is a server on offer here at all? Without it nothing is asked of one, not even of one begun earlier: it waits. */
  get offered(){return !!this.config.serverOffered&&!!this.releaseRepo;}
  get host(){const h=this.state.server?.host;if(!HOST.test(h||''))throw new Stop('host');return h;}
  /** Its own file for each server. A sign-up begun before that kept the one under this fixed name, and still finds it there. */
  get keyFile(){return path.join(this.s.dataDir,path.basename(this.state.server.keys||'server-key.json'));}
  /** Everything a screen shows. say = the words' name in ui/i18n.js; nothing secret is ever in here. */
  view(){
    const s=this.s.state,srv=this.state.server,h=this.config.hostinger,ais=this.onServer?srv?.ais||{}:Object.fromEntries(Object.entries(s.providers).map(([k,v])=>[k,v.status]));
    const on=Object.keys(ais).filter(id=>RUNS.includes(id)&&ais[id]==='verified');
    return {
      screen:this.state.screen,screens:SCREENS,language:this.language,owner:s.owner,folder:s.root||this.folder(),folderReady:!!s.folderReady,
      where:{chosen:this.state.where,serverOffered:this.offered,buy:h.buy,affiliate:h.affiliate,discount:h.discount,price:h.price,tokens:h.tokens},
      server:srv?{say:srv.asked&&!this.offered?'paused':srv.say,name:srv.host||null,choose:srv.choose||[],asked:!!srv.asked,linked:!!srv.linked,detail:srv.detail||'',hasToken:!!this.#hosting}:null,
      ais:Object.keys(providers).map(id=>({id,name:providers[id].name,offered:RUNS.includes(id),on:ais[id]==='verified',main:id===(this.onServer?srv?.main:s.brain),step:this.working[id]||null,prompt:this.prompts?.[id]||null})),
      canFinish:on.length>0,vaultKey:this.onServer?!!srv?.vaultKey:!!s.vaultKey,vaultKeyOwed:this.onServer?!!srv?.vaultKeyOwed:this.s.keyOwed,canSave:!!this.s.saveAs,browserMb:BROWSER_MB,finished:this.onServer?!!srv?.finished:!!s.completed,busy:!!this.finishing,phone:this.phone||null,
    };
  }
  folder(){return path.join(this.home||require('node:os').homedir(),'AHI');}
  async go(screen){
    const to=SCREENS.indexOf(screen);if(to<0)throw new Stop('screen');
    if(to>0&&!this.s.state.owner.trim())throw Error(t(this.language,'err.nameFirst'));
    if(to>0&&this.s.nameTaken)throw Error(t(this.language,'err.nameTaken'));
    if(to>1&&(!this.state.where||(this.onServer?!this.state.server?.asked:!this.s.state.folderReady)))throw Error(t(this.language,'signup.needPlace'));
    if(to>2&&!this.view().finished)throw Error(t(this.language,'signup.needAi'));
    this.state.screen=screen;await this.save();return this.view();
  }
  async you({owner,language}={}){await this.s.patch({...(owner!==undefined?{owner:String(owner),workspace:String(owner).trim()?t(language||this.language,'signup.spaceName',{owner:String(owner).trim()}):'My AHI'}:{}),...(language?{language}:{})});return this.view();}
  /** This computer: a folder of its own in the owner's home, unless another was picked. Never one with things in it. */
  async here({change=false}={}){
    if(this.state.server?.asked)throw Error(t(this.language,'signup.serverBegun'));
    const s=this.s,pick=s.chooseFolder;
    if(!change)s.chooseFolder=async()=>path.dirname(this.folder());
    try{await s.prepareFolder({inside:!change});}finally{s.chooseFolder=pick;}
    if(s.state.folderReady){this.state.where='computer';await this.save();}
    return this.view();
  }
  /* ── The server ── */
  /** A step on the server that ended in something the owner should read: which words, never an exception's own. */
  async say(say,more={}){this.state.server={...this.state.server,say,detail:'',...(say.startsWith('token-')?{choose:[]}:{}),...more};await this.save();return this.view();}
  async token(value){
    if(!this.offered)throw Error(t(this.language,'signup.serverNotYet'));
    try{this.#hosting=this.hosting(value);}catch{return this.say('token-shape');}
    this.state.where='server';return this.look();
  }
  async look(){
    if(this.state.server?.linked){await this.there('state').catch(()=>{});return this.view();}
    if(this.state.server?.asked){this.follow({now:true});return this.view();} // that one is being watched, with or without the key
    if(!this.#hosting)return this.say('token-again');
    let list;try{list=(await this.#hosting.servers()).map(seen);}catch(e){return this.trouble(e);}
    const fresh=list.filter(x=>x.fresh);
    if(!list.length)return this.say('pay-pending',{choose:[]});
    if(!fresh.length)return this.say(list.some(x=>x.state==='initial')?'pay-pending':'all-used',{choose:[]});
    return this.say('choose',{choose:fresh}); // one or several: the owner sees which, and says yes
  }
  trouble(e){
    if(e.code==='token-refused'||e.code==='token-shape'){this.#hosting=null;return this.say('token-refused');}
    return this.say({busy:'hosting-busy',refused:'hosting-refused','not-new':'not-new'}[e.code]||'hosting-unreachable',{detail:e.detail||''});
  }
  /** Set up the one server the owner pointed at. What must outlive this app is written before anything is asked for. */
  async choose(id){
    if(this.choosing||this.state.server?.asked)return this.view();
    if(!this.#hosting)return this.say('token-again');
    this.choosing=true;
    try{
      const h=this.#hosting,vm=await h.server(id);
      if(!seen(vm).fresh)return await this.say('not-new');
      const host=String(vm.hostname||'').toLowerCase();
      if(!HOST.test(host))return await this.say('odd-name');
      const app=await this.release();if(!app)return await this.say('no-release');
      const [templates,centers]=[await h.templates(),vm.data_center_id?[]:await h.dataCenters()];
      const os=plainUbuntu(templates),place=nearest(centers,vm.data_center_id);
      if(!os||!place)return await this.say('no-system');
      const mine={secret:secret(),key:secret(),host,ssh:sshKey()};
      const keys=`server-key-${Number(vm.id)}-${crypto.randomUUID()}.json`;
      await atomic(path.join(this.s.dataDir,keys),mine);
      const script=await h.addScript('AHI setup',serverScript({host,app,claim:hash(mine.secret)}));
      // From here a lost answer may still have been a yes, so it is on record first; follow() finds out which.
      await this.say('asking',{asked:true,id:vm.id,host,keys,script:script.id,since:this.now(),choose:[]});
      try{await h.setUp(vm.id,{template_id:os.id,data_center_id:place,post_install_script_id:script.id,ssh_keys:[mine.ssh.public]});}
      catch(e){
        if(e.code!=='unreachable'){await h.removeScript(script.id).catch(()=>{});await this.say('choose',{asked:false,script:null});return await this.trouble(e);}
      }
      await this.say('building');this.follow();return this.view();
    }catch(e){return e instanceof Stop?Promise.reject(e):this.trouble(e);}finally{this.choosing=false;}
  }
  /** Leave this server and choose again. One that is the owner's already, only while it is not finished and does not answer. Nothing at Hostinger is touched, and the way in to it stays in its own file. */
  async startOver(){
    const srv=this.state.server;
    if((srv?.linked&&this.offered&&(srv.finished||srv.say!=='lost'))||this.choosing)return this.view();
    clearTimeout(this.timer);clearTimeout(this.forget);this.prompts=undefined;this.following=false;this.watch=(this.watch||0)+1;
    Object.assign(this.state,{server:null,where:null,screen:'where'});await this.save();return this.view();
  }
  get releaseRepo(){try{const r=JSON.parse(require('node:fs').readFileSync(path.join(this.s.ahi.serverDir,'release.json'),'utf8'));return /^[\w.-]+\/[\w.-]+$/.test(r.repo)?r:null;}catch{return null;}}
  /** The Linux app of this very release, with the fingerprint GitHub keeps of it. */
  async release(){
    const r=this.releaseRepo;if(!r)return null;
    try{
      const a=await this.fetcher(`https://api.github.com/repos/${r.repo}/releases/tags/${encodeURIComponent(r.tag)}`,{headers:{Accept:'application/vnd.github+json'},redirect:'error',signal:AbortSignal.timeout(15000)}).then(x=>x.ok?x.json():null);
      const f=a?.assets?.find(x=>/^AHI-Setup-[\d.]+-linux-(x86_64|x64)\.AppImage$/.test(x.name)),m=/^sha256:([0-9a-f]{64})$/.exec(f?.digest||'');
      return m?{url:f.browser_download_url,sha256:m[1],version:String(r.tag).replace(/^v/,'')}:null;
    }catch{return null;}
  }
  async mine(){return JSON.parse(await fs.readFile(this.keyFile,'utf8'));}
  async ask(what,body,{key,timeout=60000}={}){
    if(!this.offered)throw new Stop('paused');
    const host=this.host;let r;
    try{r=await this.fetcher(`https://${host}/ahi-setup/${what}`,{...(body?{method:'POST',body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(timeout),headers:{'X-AHI-Setup':'1',...(body?{'Content-Type':'application/json'}:{}),...(key?{Authorization:`Bearer ${key}`}:{})}});}
    catch(e){throw new Stop('away',unreached(e));}
    const a=await r.json().catch(()=>null);
    if(!a)throw new Stop('away'); // the web server's own page: AHI is not up behind it yet
    if(r.ok)return a.ahi?a:a.value;
    throw a.error?Error(a.error):new Stop(a.code||'away');
  }
  /** Watch the server until it answers under its own name, then claim it. One watcher, whatever is pressed. */
  follow({now=false}={}){
    if(now&&this.following&&this.timer){clearTimeout(this.timer);this.following=false;}
    if(this.following||!this.state.server?.asked||this.state.server.linked||this.stopped||!this.offered)return;
    this.following=true;
    const mark=this.watch,over=()=>this.stopped||this.watch!==mark; // left meanwhile: this watcher says nothing more
    const again=()=>{if(over()){if(this.watch===mark)this.following=false;}else{this.timer=setTimeout(look,this.pollMs);this.timer.unref?.();}};
    const look=async()=>{
      this.timer=null;const srv=this.state.server;let why=null;
      try{
        if(!await this.ask('hello').then(a=>a.ahi==='setup',e=>{why=e.why;return false;})){
          if(this.#hosting){
            const vm=await this.#hosting.server(srv.id).catch(()=>null);
            // Asked, answer lost, and still untouched well after: it never arrived. Nothing was made; ask again.
            if(vm?.state==='initial'&&vm.actions_lock!=='locked'&&this.now()-srv.since>120000){this.following=false;await this.#hosting.removeScript(srv.script).catch(()=>{});this.state.screen='where';await this.say('choose',{asked:false,script:null,choose:[seen(vm)]});return;}
            if(['error','stopped','suspending','suspended','destroying','destroyed'].includes(vm?.state)){if(srv.say!=='server-error')await this.say('server-error');return again();}
          }
          if(over())return;
          if(why!=='no-cert')this.uncertain=null;else this.uncertain??=this.now();
          const late=this.now()-srv.since>SLOW_MS,say=this.uncertain&&this.now()-this.uncertain>=CERT_MS?'no-cert':late&&why==='no-name'?'no-name':late?'slow':'building';if(srv.say!==say)await this.say(say);
          return again();
        }
        if(over())return;
        const {secret,key}=await this.mine();
        const v=await this.ask('claim',{secret,key});
        await this.ask('step',{step:'begin',arg:{owner:this.s.state.owner,workspace:this.s.state.workspace,language:this.language,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone}},{key});
        this.following=false;
        await this.say('linked',{linked:true,...this.told(v)});
        // The token has done its work: the script goes from the owner's account, then the token from here.
        if(this.#hosting&&srv.script)await this.#hosting.removeScript(srv.script).catch(()=>{});
        this.#hosting=null;await this.say('linked',{script:null});
      }catch(e){
        if(over())return;
        if(e.code==='taken'||e.code==='not-yours'){this.following=false;this.state.screen='where';await this.say(e.code);return;}
        if(!(e instanceof Stop)&&srv.detail!==e.message)await this.say('server-trouble',{detail:String(e.message).slice(0,300)}).catch(()=>{}); // its own sentence; and it is tried again
        again();
      }
    };
    void look();
  }
  told(v){return {ais:v.ais,main:v.main,finished:v.finished,vaultKey:!!v.vaultKey,vaultKeyOwed:!!v.vaultKeyOwed};}
  async there(step,arg,timeout){
    if(!this.state.server?.linked)throw Error(t(this.language,'signup.serverSoon'));
    const {keys}=this.state.server,now=say=>this.state.server?.keys===keys?this.say(say):undefined; // left meanwhile: nothing is said of it
    try{const a=await this.ask('step',{step,arg},{key:(await this.mine()).key,timeout});if(this.state.server?.say==='lost')await now('linked');return a;}
    catch(e){if(['away','no-key','not-yours','not-claimed'].includes(e.code)&&e instanceof Stop)await now('lost');throw e instanceof Stop?Error(t(this.language,{away:'signup.serverAway',paused:'signup.serverNotYet'}[e.code]||'signup.serverNo')):e;}
  }
  /* ── The AIs ── */
  ai(id){if(!RUNS.includes(id))throw Error(t(this.language,'signup.aiNotYet'));return id;}
  async during(id,step,fn){if(this.working[id])throw Error(t(this.language,'err.busy'));this.working[id]=step;try{return await fn();}finally{delete this.working[id];}}
  /** Put the official program in place and begin its own sign-in: in its own window here, in its own words on a server. */
  async connect(id){this.ai(id);await this.during(id,'installing',async()=>{
    if(this.onServer){await this.there('install',id,300000);this.hold(id,await this.there('sign-in',id));}
    else{if(!(await this.s.checkTool(id)).installed)await this.s.installTool(id);await this.s.login(id);}
  });return this.view();}
  /**
   * What the program shows, held only while it is news: it can have a code in it. While it runs it is asked for again and
   * again; when no new word came for a while, because it ended, the line went or the screen was left, it is gone here too.
   */
  hold(id,p){if(this.stopped)return;this.prompts={[id]:p};clearTimeout(this.forget);this.forget=setTimeout(()=>{this.prompts=undefined;},this.forgetMs);this.forget.unref?.();}
  async prompt(id){if(this.onServer&&this.prompts?.[id])this.hold(id,await this.there('prompt',this.ai(id)));return this.view();}
  async type({id,keys}={}){if(this.onServer)this.hold(this.ai(id),await this.there('type',{id,keys}));return this.view();}
  async check(id){this.ai(id);await this.during(id,'checking',async()=>{
    if(this.onServer){const v=await this.there('check',id,120000);delete this.prompts?.[id];await this.say('linked',this.told(v));}
    else{await this.s.verifyProvider(id);await this.s.patch({selected:[...new Set([...this.s.state.selected,id])]});}
  });return this.view();}
  async stopPrompt(id){if(this.prompts?.[id]){await this.there('stop',id);delete this.prompts[id];}return this.view();}
  /* ── Ready ── */
  async finish(){
    if(this.finishing)return this.view();this.finishing=true;
    try{
      if(!this.view().canFinish)throw Error(t(this.language,'signup.needAi'));
      if(this.onServer)await this.say('linked',this.told(await this.there('finish',undefined,240000)));
      else{await this.s.complete();delete this.s.freshToken;this.s.state.flow='steps';await this.s.save();} // the key is in Settings; this window opens signed in. What comes later is in the eight steps
      this.state.screen='ready';await this.save();
    }finally{this.finishing=false;}
    return this.view();
  }
  /** Where a new device goes to be let in: this server's own address, whatever the server itself might say. */
  async pairing(how){const {code}=await this.there('code',how)||{};if(!/^[\w-]{4,64}$/.test(code||''))throw Error(t(this.language,'signup.serverNo'));return `https://${this.host}/?pair=${code}`;}
  /** A code for the phone's camera: good once and for ten minutes. Only where the phone can reach AHI. */
  async forPhone(){
    if(!this.onServer)return this.view();
    const url=await this.pairing();
    const {qr}=await import(pathToFileURL(path.join(this.s.ahi.serverDir,'dist','qr.js')).href);
    this.phone={squares:qr(url).map(r=>r.map(Number).join(''))};return this.view();
  }
  /** Open AHI, signed in. On a server: in the browser, with a code of its own. Another program on this computer could read
   * the address while the browser is opened, so that code lives one minute and is good once; the phone's stays as it was. */
  async open(){if(!this.onServer)return this.s.openAhi();await this.s.openExternal(await this.pairing({opens:true}));return this.view();}
  /** The owner's copy of the key to their accounts. From a server it comes over the same line as every step, straight into the file. */
  async vaultCopy(){const {saved,message}=await this.s.saveVaultKey(this.onServer?async()=>(await this.there('vault-key'))?.key:undefined);return {...this.view(),saved,message};}
  /** The key could not be made at the end of setting up: once more, for this same home. */
  async vaultRetry(){if(this.onServer)await this.say('linked',this.told(await this.there('vault-retry',undefined,240000)));else await this.s.retryVaultKey();return this.view();}
  /** Pages this flow may open, and no others. */
  async page(which){const h=this.config.hostinger,url={buy:h.buy,tokens:h.tokens,codex:'https://developers.openai.com/codex/auth'}[which];if(!url)throw Error(t(this.language,'err.unknownGuide'));await this.s.openExternal(url);return this.view();}
  /** The address an official program is asking its owner to open: one it is showing now, on its maker's own site. */
  async link(url){
    let u;try{u=new URL(url);}catch{u=null;}
    const shown=Object.values(this.prompts||{}).some(p=>p.text.includes(url));
    if(!u||!shown||u.protocol!=='https:'||u.username||!/^(([\w-]+\.)*(claude\.ai|claude\.com|anthropic\.com|openai\.com|chatgpt\.com))$/.test(u.host))throw Error(t(this.language,'err.unknownGuide'));
    await this.s.openExternal(url);return this.view();
  }
  stop(){this.stopped=true;clearTimeout(this.timer);clearTimeout(this.forget);this.prompts=undefined;}
  async invoke(method,arg){
    const m={load:()=>this.view(),go:()=>this.go(arg),you:()=>this.you(arg),here:()=>this.here(arg),token:()=>this.token(arg),look:()=>this.look(),'start-over':()=>this.startOver(),'vault-retry':()=>this.vaultRetry(),choose:()=>this.choose(arg),connect:()=>this.connect(arg),prompt:()=>this.prompt(arg),type:()=>this.type(arg),'stop-prompt':()=>this.stopPrompt(arg),check:()=>this.check(arg),finish:()=>this.finish(),phone:()=>this.forPhone(),'vault-copy':()=>this.vaultCopy(),open:()=>this.open(),page:()=>this.page(arg),link:()=>this.link(arg)};
    if(!Object.hasOwn(m,method))throw Error(t(this.language,'err.unknownAction'));
    return m[method]();
  }
}
module.exports={SignUp,RUNS,sshKey};
