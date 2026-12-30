// AHI's Setup on the owner's own server. The server has no screen: the AHI app on the owner's computer shows the
// screens and asks this for each step, over the server's own https name. It listens on this machine only, behind the
// web server that holds the certificate.
//   Who may ask: the first to bring the secret whose fingerprint came with this server. It brings its own key along,
//   and that key alone is let in from then on; the secret is spent. The same app asking again (its answer was lost) is
//   told yes again, anyone else no.
const http=require('node:http');
const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {SetupService}=require('./service.cjs');
const {OfficialPrompt}=require('./official-prompt.cjs');
const {atomic}=require('./system.cjs');
const {providers}=require('./catalog.cjs');
const {read:readKey}=require('./vault-key.cjs');
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.length===b.length&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));
const KEY=/^[\w-]{40,128}$/;
const LOGIN={claude:['auth','login'],codex:['login','--device-auth']}; // Codex's own way for a machine with no browser
class Refused extends Error{constructor(status,code){super(code);this.status=status;this.code=code;}}
class ServerAgent{
  constructor({dataDir,host,claim,service,launch,retryMs=5000}){Object.assign(this,{dataDir,host,claim,service,launch,retryMs});this.tries=[];this.prompts=new Map();}
  async init(){
    this.file=path.join(this.dataDir,'claimed.json');
    try{this.owner=JSON.parse(await fs.readFile(this.file,'utf8')).key;}catch(e){if(e.code!=='ENOENT')throw e;this.owner=null;} // unreadable is not unclaimed
    if(this.service.state.completed)this.keepRunning();
  }
  /** Written before it is answered: a crash in between cannot leave the secret good for a second person. */
  async take({secret,key}={}){
    // The right secret is let through however many wrong ones came: strangers knocking never keep the owner out.
    if(typeof secret!=='string'||typeof key!=='string'||!KEY.test(secret)||!KEY.test(key)||!same(hash(secret),this.claim)){
      const now=Date.now();this.tries=this.tries.filter(t=>now-t<60000);
      if(this.tries.length>=30)throw new Refused(429,'slow-down');
      this.tries.push(now);throw new Refused(403,'not-yours');
    }
    this.taking=(this.taking||Promise.resolve()).catch(()=>{}).then(async()=>{
      if(!this.owner){await atomic(this.file,{key:hash(key),at:new Date().toISOString()});this.owner=hash(key);}
      if(!same(hash(key),this.owner))throw new Refused(409,'taken');
    });
    await this.taking;return this.view();
  }
  known(id){if(!Object.hasOwn(LOGIN,id))throw new Refused(400,'unknown-ai');return id;}
  view(){
    const s=this.service.state;
    return {ready:!!s.folderReady,finished:!!s.completed,main:s.brain,running:!!this.service.ahiUrl,vaultKey:!!s.vaultKey,vaultKeyOwed:this.service.keyOwed,ais:Object.fromEntries(Object.keys(providers).map(id=>[id,s.providers[id]?.status||null]))};
  }
  /** Each step by name, and nothing else of Setup's: no folder of the caller's choosing, no file, no command. */
  async step(name,arg){
    const s=this.service;
    switch(name){
      case 'state':return this.view();
      case 'begin':{
        await s.patch({owner:String(arg?.owner||'').slice(0,100),workspace:String(arg?.workspace||'My AHI').slice(0,100),language:arg?.language});
        try{new Intl.DateTimeFormat('en',{timeZone:arg?.timezone});s.state.timezone=arg?.timezone;}catch{/* the server's own */}
        await s.prepareFolder({inside:true});return this.view();
      }
      // The owner's app stops listening after 300 seconds, whatever limit it asks for: what went wrong is said before that. What came down is kept for the next try.
      case 'install':await s.installTool(this.known(arg),{timeout:270000});return this.view();
      case 'sign-in':{
        const id=this.known(arg);
        for(const p of this.prompts.values())p.stop();this.prompts.clear();
        const c=await s.cli(id),p=new OfficialPrompt({command:c.command,args:[...c.args,...LOGIN[id]],home:c.home,env:c.env,...(this.launch?{launch:this.launch}:{})});
        this.prompts.set(id,p);return p.view();
      }
      case 'prompt':return this.prompts.get(this.known(arg))?.view()||{running:false,text:''};
      case 'type':{const p=this.prompts.get(this.known(arg?.id));if(!p?.type(arg.keys))throw new Refused(409,'not-running');return p.view();}
      case 'stop':this.prompts.get(this.known(arg))?.stop();this.prompts.delete(arg);return {running:false,text:''};
      case 'check':await s.verifyProvider(this.known(arg));this.prompts.get(arg)?.stop();this.prompts.delete(arg);return this.view();
      case 'finish':{
        s.state.remote={stage:'configured',hostname:this.host,by:'server'};
        await s.complete();delete s.freshToken; // the owner's key stays on this server; a device is let in with a code
        await s.ensureAhi();this.keepRunning();return this.view();
      }
      case 'code':return this.deviceCode({opens:arg?.opens===true});
      case 'vault-key':{const key=s.state.vaultKey&&await readKey(s.state.vaultKey);if(!key)throw new Refused(404,'no-key');return {key};} // the owner's own copy
      case 'vault-retry':await s.retryVaultKey();return this.view();
      default:throw new Refused(404,'unknown-step');
    }
  }
  /** One new device: a code AHI makes, good once and for ten minutes, or for one minute when Setup opens the browser with it (opens). Only the code: where to bring it, the app knows. */
  async deviceCode(how){
    if(!this.service.state.completed)throw new Refused(409,'not-finished');
    const a=await this.service.deviceCode(how);if(!a?.code)throw new Refused(502,'no-code'); // AHI is starting
    return {code:a.code,until:a.until};
  }
  /** AHI starts with the server, and again if it stops. */
  keepRunning(){
    if(this.keeping)return;this.keeping=true;
    const look=async()=>{
      if(this.stopped)return;
      const child=this.service.ahiChild,up=child&&child.exitCode===null&&child.signalCode===null;
      if(!up&&this.service.state.completed)await this.service.ensureAhi().catch(e=>process.stderr.write(`AHI could not start: ${e.message}\n`));
      this.timer=setTimeout(look,this.retryMs);
    };
    this.timer=setTimeout(look,0);
  }
  async handle(req,res){
    const send=(status,body)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(body));};
    try{
      if(req.headers.host!==this.host)throw new Refused(421,'wrong-name');
      if(req.method==='GET'&&req.url==='/ahi-setup/hello')return send(200,{ahi:'setup',claimed:!!this.owner});
      if(req.method!=='POST'||!['/ahi-setup/claim','/ahi-setup/step'].includes(req.url))throw new Refused(404,'not-here');
      // Not a browser's request: a page elsewhere can send neither this header nor the key.
      if(req.headers['content-type']!=='application/json'||req.headers['x-ahi-setup']!=='1'||req.headers.origin)throw new Refused(400,'not-an-app');
      if(req.url==='/ahi-setup/step'&&!(this.owner&&same(hash(/^Bearer ([\w-]{40,128})$/.exec(req.headers.authorization||'')?.[1]||''),this.owner)))throw new Refused(401,'not-yours');
      let body='';for await(const chunk of req){body+=chunk;if(body.length>16384)throw new Refused(413,'too-large');}
      let asked;try{asked=JSON.parse(body);}catch{throw new Refused(400,'not-json');}
      send(200,{ok:true,value:req.url==='/ahi-setup/claim'?await this.take(asked):await this.step(asked.step,asked.arg)});
    }catch(e){send(e.status||409,{ok:false,code:e.code||'failed',error:e instanceof Refused?'':e.message});} // Setup's own errors are sentences for the owner
  }
  async listen(port=0){this.server=http.createServer((q,r)=>void this.handle(q,r));await new Promise((ok,no)=>{this.server.once('error',no);this.server.listen(port,'127.0.0.1',ok);});return this.server.address().port;}
  async stop(){this.stopped=true;clearTimeout(this.timer);for(const p of this.prompts.values())p.stop();this.server?.closeAllConnections?.();await new Promise(ok=>this.server?this.server.close(ok):ok());await this.service.stopAhi();}
}
async function startServerAgent({dataDir,parent,host,claim,port,...options}){
  const service=new SetupService({dataDir,chooseFolder:async()=>parent,openExternal:async()=>{},...options.service});
  await service.init();service.state.flow='signup';
  const agent=new ServerAgent({dataDir,host,claim,service,...options.agent});await agent.init();
  return {agent,service,port:await agent.listen(port)};
}
module.exports={ServerAgent,startServerAgent,LOGIN,hash};
