const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const crypto=require('node:crypto');
const {providers,voices,connections}=require('./catalog.cjs');
const {atomic,exists,isInsideDir,realDirectory,run,terminal}=require('./system.cjs');
const vaultKey=require('./vault-key.cjs');
const runtime=require('./ahi-runtime.cjs');
const homeUpdate=require('./home-update.cjs');
const {isLang,systemLang,t}=require('../ui/i18n.js');
const STEPS=['space','folder','models','brain','voice','remote','connections','ready'];
// The AIs an agent can work on in this version. None is chosen beforehand and none is needed by name: every agent
// starts on the one the owner connected, and with more than one, on the one they pick. Inside AHI it is a choice per agent.
const RUNS=['claude','codex'];
// Which settings a running server was given; never the settings themselves.
const digest=(...env)=>crypto.createHash('sha256').update(JSON.stringify(env.map(e=>Object.entries(e).sort(([a],[b])=>a<b?-1:1)))).digest('hex');
// A held update as the screens see it: which version, and why.
const held=j=>({to:j.to,reason:j.error});
// Where a home's update stands, down to the moment it was written: a server chosen for one state is never started on another.
const homeMark=({have,j})=>JSON.stringify([have,j]);
const handoffFile=managed=>path.join(managed,'setup-handoff.json');
// The setup answers a finish depends on (the language is not one: it follows Settings and never reopens setup).
const answers=s=>JSON.stringify([s.owner,s.workspace,s.selected,s.brain,s.connections]);
class SetupService {
  // ahi = { serverDir, seed, port }: the bundled AHI server and the hidden OS folder's seed (absent = setup handoff only).
  // inWindow: the desktop app shows AHI in its own window (else Open AHI opens the browser).
  // systemLanguages: the OS's preferred languages; a new setup starts in the first one AHI speaks (Hebrew or English).
  // signUp: may a new setup open with the four screens (the desktop app)? A server's own Setup has its eight steps.
  // saveAs: asks the owner where to keep a file; resolves to a path, or to null.
  // vaultHome: the user's own home folder, where the key to the owner's accounts is kept (vault-key.cjs). Absent = none is made.
  // appDir: the folder the app itself is installed in. An update or uninstall deletes it whole, so no home goes there.
  constructor({dataDir,chooseFolder,openExternal,node=process.execPath,npmCli,runner=run,launchTerminal=terminal,keyring,fetcher=fetch,sandboxRoot,ahi,inWindow=false,systemLanguages=[],appDir,signUp=false,saveAs,vaultHome}={}){
    Object.assign(this,{dataDir,chooseFolder,openExternal,node,npmCli,runner,launchTerminal,keyring,fetcher,sandboxRoot,ahi,inWindow,systemLanguages,appDir,fourScreens:signUp,saveAs,vaultHome});
    this.busy=new Set();
  }
  async init(){
    await fs.mkdir(this.dataDir,{recursive:true,mode:0o700});
    this.file=path.join(this.dataDir,'setup.json');
    if(await exists(this.file)){this.state=JSON.parse(await fs.readFile(this.file,'utf8'));if(this.state.version!==1)throw Error(t(this.language,'err.otherVersion'));}
    else this.state={version:1,id:crypto.randomUUID(),step:'space',owner:'',workspace:'My AHI',root:null,selected:[],providers:{},brain:null,voice:{},remote:{stage:'later'},connections:[],completed:false,language:systemLang(this.systemLanguages)};
    await this.repairFinished();
    if(this.state.flow!=='steps'&&this.canSignUp)await this.openSignUp();
    return this.snapshot();
  }
  /** Are the four screens for this setup? A new one only: one begun or finished in the eight steps, or in an earlier
   * version, goes on in those, and so does one the four screens finished here: what comes later (a voice, the phone) is there. */
  get canSignUp(){
    const s=this.state,begun=s.root||s.everCompleted||s.completed;
    return this.fourScreens&&require('./signup-config.cjs').on&&!s.completed&&(s.flow==='signup'||!begun);
  }
  async openSignUp(){
    const {SignUp}=require('./signup.cjs');
    this.signUp=new SignUp(this);await this.signUp.init();await this.save();return this.snapshot();
  }
  /** Out of the four screens, into the eight steps, with what was done so far. A server that is being made keeps them. */
  async stepByStep(){
    if(this.signUp?.state.server?.asked)throw Error(t(this.language,'signup.serverBegun'));
    this.signUp?.stop();this.signUp=null;this.state.flow='steps';return this.save();
  }
  /** Up to 0.2.5 the setup screens re-saving an unchanged name marked a finished setup unfinished (see patch()), and
   * that was saved. Put it back only on proof: the record runtime.install() writes as its very last step (so only
   * after a finish fully succeeded) is in this setup's own home (its setup-owner.json is this setup's), names this
   * setup and folder, and holds exactly the answers saved now. Homes finished before that record existed are not
   * guessed at: setup shows its last screen, and one Finish (which changes none of the owner's files) writes it. */
  async repairFinished(){
    const s=this.state;
    if(s.completed||!this.ahi||!s.folderReady||!RUNS.includes(s.brain)||s.providers[s.brain]?.status!=='verified')return;
    try{
      const managed=await this.managed(); // refuses a home whose setup-owner.json is another setup's
      const done=JSON.parse(await fs.readFile(runtime.finishedFile(managed),'utf8'));
      if(done.setupId!==s.id||done.root!==s.root||done.answers!==answers(s)||!await exists(handoffFile(managed)))return;
      s.completed=s.everCompleted=true;await this.save();
    }catch{/* no home, another setup's home, or no complete finish: setup really is unfinished */}
  }
  /** The AI the agents start on: the one picked, else the one that is connected. */
  get main(){return RUNS.includes(this.state.brain)?this.state.brain:RUNS.find(id=>this.state.providers[id]?.status==='verified')??null;}
  snapshot(){return structuredClone({...this.state,catalog:{providers,voices,runs:RUNS},platform:process.platform,ahiReady:!!this.ahi,ahiUrl:this.ahiUrl||null,inWindow:this.inWindow,signUp:!!this.signUp&&this.state.flow!=='steps',canSignUp:this.canSignUp&&!this.state.root,canSave:!!this.saveAs,vaultKeyOwed:this.keyOwed||undefined,update:this.heldUpdate||null,...(this.freshToken?{token:this.freshToken}:{})});}
  async save(){const record=structuredClone(this.state);this.saveChain=(this.saveChain||Promise.resolve()).catch(()=>{}).then(()=>atomic(this.file,record));await this.saveChain;return this.snapshot();}
  async exclusive(key,fn){if(this.busy.has(key))throw Error(t(this.language,'err.busy'));this.busy.add(key);try{return await fn();}finally{this.busy.delete(key);}}
  async root(){if(!this.state.root)throw Error(t(this.language,'err.chooseFolderFirst'));const root=await realDirectory(this.state.root,this.language);const marker=JSON.parse(await fs.readFile(path.join(root,'AHI_OS','setup-owner.json'),'utf8'));if(marker.id!==this.state.id)throw Error(t(this.language,'err.otherSetup'));return root;}
  async managed(){return realDirectory(path.join(await this.root(),'AHI_OS'),this.language);}
  async directory(...parts){let current=await this.managed();for(const part of parts){current=path.join(current,part);try{await fs.mkdir(current,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}await realDirectory(current,this.language);}return current;}
  async providerHome(id){if(!providers[id])throw Error(t(this.language,'err.chooseProvider'));
    if(id==='codex')await this.directory('providers',id,'.codex'); // Codex will not start, not even to sign in, without its own folder
    return this.directory('providers',id);}
  async cli(id){
    const p=providers[id],home=await this.providerHome(id),tools=path.join(await this.managed(),'tools');
    const pkg=path.join(tools,'node_modules',...p.package.split('/'),'package.json');
    if(await exists(pkg)){const info=JSON.parse(await fs.readFile(pkg,'utf8'));const bin=typeof info.bin==='string'?info.bin:info.bin[p.bin],target=path.resolve(path.dirname(pkg),bin),env={PATH:path.dirname(this.node)+path.delimiter+(process.env.PATH||'')};return /\.[cm]?js$/i.test(target)?{command:this.node,args:[target],home,env}:{command:target,args:[],home,env};}
    return {command:p.bin,args:[],home,env:{}};
  }
  /** Where a program this computer has of its own is, for the server: its PATH need not be the one this app has. */
  async onPath(name){for(const dir of (process.env.PATH||'').split(path.delimiter).filter(Boolean)){const file=path.join(dir,process.platform==='win32'?`${name}.exe`:name);if(await fs.access(file,fs.constants.X_OK).then(()=>fs.stat(file)).then(s=>s.isFile(),()=>false))return file;}return null;}
  async checkTool(id){const c=await this.cli(id);const r=await this.runner(c.command,[...c.args,'--version'],{home:c.home,env:c.env});return {installed:r.code===0,message:r.code===0?t(this.language,'setup.msg.cliAvailable'):t(this.language,'setup.msg.cliMissing')};}
  async installTool(id,{timeout=300000}={}){return this.exclusive('install',async()=>{
    if(!providers[id])throw Error(t(this.language,'err.unsupportedProvider'));
    const tools=await this.directory('tools');
    const manifest=path.join(tools,'package.json');
    const policy=await exists(manifest)?JSON.parse(await fs.readFile(manifest,'utf8')):{name:'ahi-private-provider-tools',private:true};
    // npm 12 requires explicit script policy. Allow only the known official CLI and native dependencies.
    policy.allowScripts={...policy.allowScripts,'@anthropic-ai/claude-code':true,'@openai/codex':true,'@google/gemini-cli':true,'node-pty':true,'@lydell/node-pty':true,'@lvce-editor/verror':true};
    await atomic(manifest,policy);
    const npm=this.npmCli||path.join(path.dirname(require.resolve('npm/package.json')),'bin','npm-cli.js').replace('app.asar/','app.asar.unpacked/');
    const result=await this.runner(this.node,[npm,'install','--prefix',tools,'--registry=https://registry.npmjs.org','--no-audit','--no-fund',providers[id].package],{home:await this.providerHome(id),cwd:tools,env:{PATH:path.dirname(this.node)+path.delimiter+(process.env.PATH||''),npm_config_cache:path.join(tools,'.cache')},timeout});
    if(result.code!==0)throw Error(t(this.language,'err.installFailed'));
    const check=await this.checkTool(id);if(!check.installed)throw Error(t(this.language,'err.cliWontStart'));return check;
  });}
  async login(id){if(!(await this.checkTool(id)).installed)throw Error(t(this.language,'err.installCliFirst'));const c=await this.cli(id);return this.launchTerminal(c.command,[...c.args,...providers[id].login],c.home,{extraEnv:c.env,lang:this.language});}
  async verifyProvider(id){return this.exclusive('provider',async()=>{
    const c=await this.cli(id),p=providers[id];let valid=false;
    if(p.status){const status=await this.runner(c.command,[...c.args,...p.status],{home:c.home,env:c.env});valid=status.code===0;if(id==='claude'&&valid){try{valid=JSON.parse(status.out).loggedIn===true;}catch{valid=false;}}}
    else valid=true; // Gemini has no auth-status command: only a successful model probe can connect it.
    // Linked once stays known: a sign-in that never worked is not one that was lost.
    const was=this.state.providers[id],linked=was?.linked===true||was?.status==='verified';
    if(!valid){this.state.providers[id]={status:'disconnected',linked};if(this.state.brain===id)this.state.brain=null;await this.save();throw Error(t(this.language,'err.notSignedIn'));}
    const prompt='Reply with only AHI_READY. Do not use any tools, read files, or take actions.';
    const args=id==='claude'?['-p',prompt,'--tools','']:id==='codex'?['exec','--skip-git-repo-check','--sandbox','read-only',prompt]:['-p',prompt,'--output-format','json'];
    const probe=await this.runner(c.command,[...c.args,...args],{home:c.home,env:c.env,timeout:90000});
    valid=probe.code===0&&probe.out.includes('AHI_READY');
    const program=valid&&c.command===p.bin?await this.onPath(p.bin):null;
    this.state.providers[id]={status:valid?'verified':'unavailable',linked:linked||valid,checkedAt:new Date().toISOString(),...(program?{program}:{})};
    if(valid&&!this.state.brain&&RUNS.includes(id))this.state.brain=id;
    if(!valid&&this.state.brain===id)this.state.brain=null;
    await this.save();await this.tellServer(valid?{signedIn:id}:{});
    if(!valid)throw Error(t(this.language,'err.modelCheckFailed'));
    return this.snapshot();
  });}
  /** inside: the folder is where AHI's own goes, whatever it is called (an owner, or a server's user, named "ahi"). */
  async prepareFolder({inside=false}={}){return this.exclusive('folder',async()=>{
    if(this.state.folderReady){await this.root();return this.snapshot();}
    const chosen=this.state.root||await this.chooseFolder();if(!chosen)return this.snapshot();
    const parent=await realDirectory(chosen,this.language);
    const root=!inside&&path.basename(parent).toLowerCase()==='ahi'?parent:path.join(parent,'AHI');
    if(this.sandboxRoot&&!root.startsWith(path.resolve(this.sandboxRoot)+path.sep))throw Error(t(this.language,'err.previewSandbox'));
    if(this.appDir&&isInsideDir(await fs.realpath(this.appDir).catch(()=>path.resolve(this.appDir)),root))throw Error(t(this.language,'err.insideApp'));
    if(await exists(root)){
      await realDirectory(root,this.language);
      const items=await fs.readdir(root);
      if(items.length){const claim=path.join(root,'.ahi-setup-claim');if(!this.state.root||!await exists(claim)||(await fs.readFile(claim,'utf8'))!==this.state.id)throw Error(t(this.language,'err.folderNotEmpty'));}
    }
    const disk=await fs.statfs(parent);if(Number(disk.bavail)*Number(disk.bsize)<1024**3)throw Error(t(this.language,'err.diskSpace'));
    await fs.mkdir(root,{recursive:true,mode:0o700});
    const marker=path.join(root,'.ahi-setup-claim');if(!await exists(marker))await fs.writeFile(marker,this.state.id,{flag:'wx',mode:0o600});
    this.state.root=root;await this.save();
    // Do not follow pre-existing children or adopt another installation.
    for(const name of ['Personal','Work','AHI_OS']){const child=path.join(root,name);if(await exists(child))await realDirectory(child,this.language);else await fs.mkdir(child,{mode:0o700});}
    await atomic(path.join(root,'AHI_OS','setup-owner.json'),{id:this.state.id,version:1});
    this.state.folderReady=true;return this.save();
  });}
  async saveVoice({id,key,allowEnv=false}){return this.exclusive('voice',async()=>{
    const voice=voices[id];if(!voice)throw Error(t(this.language,'err.chooseVoice'));
    if(typeof key!=='string'||key.length<12||key.length>4096||/[\r\n\0]/.test(key))throw Error(t(this.language,'err.invalidKey'));
    let response;
    try{response=await this.fetcher(voice.endpoint,{headers:{[voice.header]:voice.prefix+key,...(id==='cartesia'?{'Cartesia-Version':'2025-04-16'}:{})},signal:AbortSignal.timeout(15000),redirect:'error'});}catch{throw Error(t(this.language,'err.voiceUnreachable'));}
    if(!response.ok)throw Error(response.status===401||response.status===403?t(this.language,'err.keyRejected'):t(this.language,'err.keyUnverified'));
    // Availability is separate from capability. The installed voice runtime selects and tests an actual voice.
    let storage='keychain',reference=`${this.state.id}:${id}`;
    try{if(!this.keyring)throw Error();await this.keyring.set(reference,key);}catch{
      if(!allowEnv)throw Error(t(this.language,'err.keychainUnavailable'));
      storage='env';const directory=await this.directory('credentials');
      if(process.platform==='win32'){const acl=await this.runner('icacls.exe',[directory,'/inheritance:r','/grant:r',`${os.userInfo().username}:(OI)(CI)F`],{home:directory});if(acl.code!==0)throw Error(t(this.language,'err.windowsAcl'));}else await fs.chmod(directory,0o700);
      reference=path.join(directory,`${id}.env`);
      await atomic(reference,`${voice.env}=${JSON.stringify(key)}\n`);
    }
    this.state.voice[id]={storage,reference,...(storage==='keychain'?{service:'org.ahi.setup'}:{}),status:'key-verified',checkedAt:new Date().toISOString()};const saved=await this.save();await this.tellServer();return saved;
  });}
  /** AHI calls a sender it does not know "unknown". Somebody who already has that name keeps it. */
  get nameTaken(){const s=this.state;return !s.completed&&!s.everCompleted&&s.owner.trim().toLowerCase()==='unknown';}
  async navigate(step){
    if(!STEPS.includes(step))throw Error(t(this.language,'err.unknownStep'));
    const i=STEPS.indexOf(step);
    if(i>0&&(!this.state.owner.trim()||!this.state.workspace.trim()))throw Error(t(this.language,'err.nameFirst'));
    if(i>0&&this.nameTaken)throw Error(t(this.language,'err.nameTaken'));
    if(i>1)await this.root();
    if(i>2&&this.state.providers[this.main]?.status!=='verified')throw Error(t(this.language,'err.needAi'));
    if(i>3)this.state.brain=this.main; // verified, checked just above
    this.state.step=step;return this.save();
  }
  async patch(values){
    const before=answers(this.state);
    for(const key of Object.keys(values))if(!['owner','workspace','selected','brain','connections','language'].includes(key))throw Error(t(this.language,'err.unsupportedField'));
    if(values.owner!==undefined){if(typeof values.owner!=='string'||values.owner.length>100)throw Error(t(this.language,'err.nameTooLong'));this.state.owner=values.owner;}
    if(values.workspace!==undefined){if(typeof values.workspace!=='string'||values.workspace.length>100)throw Error(t(this.language,'err.workspaceTooLong'));this.state.workspace=values.workspace;}
    if(values.selected!==undefined){if(!Array.isArray(values.selected)||values.selected.some(id=>!providers[id]))throw Error(t(this.language,'err.unsupportedProvider'));this.state.selected=[...new Set(values.selected)];}
    if(values.brain!==undefined){if(!RUNS.includes(values.brain))throw Error(t(this.language,'signup.aiNotYet'));if(this.state.providers[values.brain]?.status!=='verified')throw Error(t(this.language,'err.verifiedModel'));this.state.brain=values.brain;}
    if(values.language!==undefined){if(!isLang(values.language))throw Error(t(this.language,'err.unsupportedLanguage'));this.state.language=values.language;}
    if(values.connections!==undefined){if(!Array.isArray(values.connections)||values.connections.some(id=>!connections.includes(id)))throw Error(t(this.language,'err.unsupportedConnection'));this.state.connections=[...new Set(values.connections)];}
    // Only a real change makes a new finish necessary. The setup screens re-save the name on every click, so a
    // finished owner who opens Setup from the tray and looks around must not land back in setup on the next start.
    // That it once was finished stays on record: a setup.json from before 0.3.0 says so only here.
    if(answers(this.state)!==before){if(this.state.completed)this.state.everCompleted=true;this.state.completed=false;}
    return this.save();
  }
  /** Finish setup. An AHI that will not start is what brings an owner back here, so this may be a home in the middle of an
   * update: it is ours alone while this writes (or our own running server has it, and then nothing is open), never during
   * an open, and what an update left open is finished first. */
  async complete(){return this.exclusive('open',async()=>{
    await this.navigate('ready');
    await this.verifyProvider(this.state.brain);
    const managed=await this.managed(),child=this.ahiChild,running=child&&child.exitCode===null&&child.signalCode===null;
    const free=this.ahi&&!running?await this.ownHome(managed):null;
    try{
      if(free&&(await homeUpdate.recover({managed,version:await homeUpdate.versionOf(this.ahi.serverDir),log:line=>runtime.logLine(managed,line)})).at==='newer')throw new homeUpdate.UpdateError('newer');
      return await this.writeFinish(managed);
    }catch(e){throw this.updateStop(e);}finally{await free?.();}
  });}
  /** The handoff comes after everything else a home needs: one that is there means a finish got that far, so a home without
   * its owner's key has lost it. setup.json says the same: everCompleted is never turned off again. */
  async writeFinish(managed){
    const handoff=handoffFile(managed),usedBefore=this.state.everCompleted||this.state.completed||await exists(handoff);
    if(this.ahi){const made=await runtime.install({managed,seed:this.ahi.seed,owner:this.state.owner,language:this.language,timezone:this.state.timezone,serverDir:this.ahi.serverDir,port:this.ahi.port,finished:{setupId:this.state.id,root:this.state.root,answers:answers(this.state)},usedBefore,main:this.state.brain});if(made.token)this.freshToken=made.token;}
    // For a new home only: one that was used may hold things locked with a key that is lost, and a new key would hide that.
    // That it is owed is written down before the handoff, which makes this a used home: a stop in between leaves it owed.
    if(this.ahi&&this.vaultHome&&(!usedBefore||this.state.vaultKeyOwed)&&!this.state.vaultKey){this.state.vaultKeyOwed=true;await this.save();await this.makeVaultKey();}
    const config={schemaVersion:1,setupId:this.state.id,owner:this.state.owner,workspace:this.state.workspace,root:this.state.root,defaultBrain:this.state.brain,providers:this.state.providers,providerHomes:Object.fromEntries(await Promise.all(Object.keys(this.state.providers).map(async id=>[id,await this.providerHome(id)]))),voice:this.state.voice,remote:this.state.remote,pendingConnections:this.state.connections,agentHandoff:{status:'pending-runtime',brief:'Finish optional connections with the owner; keep Personal and Work separate and use the existing AHI memory system.'}};
    await atomic(handoff,config);
    this.state.completed=this.state.everCompleted=true;return this.save();
  }
  /** The key that is there already, or a new one. It stays owed until a server has started with it (ensureAhi). */
  async makeVaultKey(){
    const made=await vaultKey.keyFor({home:this.vaultHome,runner:this.runner}).catch(()=>null);
    if(made)this.state.vaultKey=made;
    return !!made;
  }
  /** Said to the owner: a key that is made and only waits for the first start is nothing to them, unless they tried again and that start failed. */
  get keyOwed(){return !!this.state.vaultKeyOwed&&(!this.state.vaultKey||!!this.keyAgain);}
  /** Try again to make a key that could not be made. AHI reads it when it starts, so a server that is running starts anew. */
  async retryVaultKey(){
    if(!this.state.vaultKeyOwed)return this.snapshot();
    this.keyAgain=true;
    await this.exclusive('open',async()=>{
      const made=await this.makeVaultKey();await this.save();if(!made)throw Error(t(this.language,'vault.failedAgain'));
      await this.stopAhi();
    });
    await this.ensureAhi();
    return this.snapshot();
  }
  /** The owner's own copy of that key, in the place they pick. bring: gets it from where it is, when that is not here. */
  async saveVaultKey(bring=()=>this.state.vaultKey?vaultKey.read(this.state.vaultKey):null){
    const lang=this.language,to=await this.saveAs?.('AHI account key.txt');if(!to)return {saved:false};
    const key=await bring();if(!key)throw Error(t(lang,'vault.missing'));
    let own;try{own=await vaultKey.copyTo(key,to,{runner:this.runner});}catch(e){throw Error(t(lang,e.code==='EEXIST'?'vault.exists':'vault.notSaved'));}
    return {saved:true,open:!own,message:t(lang,own?'vault.saved':'vault.savedOpen')};
  }
  /**
   * The voice settings the AHI server needs, from the keys this setup verified: each key read back from the
   * keychain (or its private fallback file) and handed only to the server process, never logged or saved here.
   * Speaking voice: OpenAI, then Cartesia, ElevenLabs, Gemini. Transcription (needed to hear you): Cartesia, then OpenAI.
   */
  async voiceEnv(){
    const env={};
    for(const [id,v] of Object.entries(this.state.voice||{})){
      const spec=voices[id];if(!spec||v.status!=='key-verified')continue;
      let key=null;
      try{
        if(v.storage==='keychain'&&this.keyring?.get)key=await this.keyring.get(v.reference);
        else if(v.storage==='env'){const line=(await fs.readFile(v.reference,'utf8')).split('\n').find(l=>l.startsWith(spec.env+'='));if(line)key=JSON.parse(line.slice(spec.env.length+1));}
      }catch{key=null;}
      if(typeof key==='string'&&key)env[spec.env]=key;
    }
    const tts=['openai','cartesia','elevenlabs','gemini'].find(id=>env[voices[id].env]);
    const stt=['cartesia','openai'].find(id=>env[voices[id].env]);
    if(tts)for(const agent of runtime.AGENTS)env[`${agent.toUpperCase()}_TTS_PROVIDER`]=tts;
    if(stt)env.VOICE_STT_PROVIDER=stt;
    if(tts&&stt)env.VOICE_MODE_ENABLED='true';
    return env;
  }
  /**
   * A voice key saved here, or a brain linked: the running server takes it at once (src/setup/live-env.ts), no restart.
   * A voice setting that is gone falls back to the owner's own file. A server that cannot take it (the release an
   * update went back to, one this app did not start) gets it at the next open, as ensureAhi compares the digest: that
   * covers what the server really has, so it moves only when the server says it took the change, and only by what was
   * sent; no answer, or another change sent meanwhile, means unknown. Anything else in the owner's file (a model, a
   * budget) still waits for the next open. */
  async tellServer(more={}){
    if(!this.ahiChild?.connected||this.heldUpdate)return;
    const managed=await this.managed(),settings=await homeUpdate.readSettings(managed,{serverDir:this.ahi.serverDir,kept:this.ahi.kept}),{extra:was,settings:had}=this.ahiGiven,extra={...await this.voiceEnv(),...(was.AHI_APP_URL?{AHI_APP_URL:was.AHI_APP_URL}:{})};
    const env=Object.fromEntries(Object.keys({...was,...extra}).filter(k=>k!=='AHI_APP_URL').map(k=>[k,extra[k]??settings[k]??null]));
    const child=this.ahiChild,id=this.told=(this.told||0)+1,known=this.ahiEnvId;
    this.ahiEnvId=null; // what it has is unknown until it answers: without an answer the next open starts it again
    const took=await this.askServer(child,{type:'ahi:setup',id,env,...more},'ahi:setup-applied');
    if(!took||!known||this.told!==id||this.ahiChild!==child)return;
    const now={...had};
    for(const k of Object.keys(env))if(k in settings)now[k]=settings[k];else delete now[k];
    this.ahiGiven={extra,settings:now};this.ahiEnvId=this.envId(extra,now);
  }
  /** The private line to the server this app started, and to no other: its answer to one message, or null. */
  askServer(child,message,answer){return new Promise(done=>{
    const timer=setTimeout(()=>end(null),this.ahi.tellWait??3000),heard=m=>{if(m?.type===answer&&m.id===message.id)end(m);},gone=()=>end(null);
    const end=v=>{clearTimeout(timer);child.off('message',heard);child.off('exit',gone);done(v);};
    child.on('message',heard);child.on('exit',gone);
    try{child.send(message,e=>{if(e)end(null);});}catch{end(null);} // it is stopping
  });}
  /** A code that lets one new device in as the owner: from the server this app started, or null. */
  async deviceCode({opens=false}={}){const child=this.ahiChild;return child?.connected?this.askServer(child,{type:'ahi:new-code',id:crypto.randomUUID(),opens},'ahi:new-code'):null;}
  /** What a server is given only as it starts: when this changes, it starts anew. */
  envId(extra,settings){return digest(extra,settings,{key:this.state.vaultKey||''});}
  /** Stop the AHI server this app started, if it is still running; resolves once it has exited. */
  async stopAhi(){const child=this.ahiChild;this.ahiChild=null;await runtime.stop(child);}
  /** Start the bundled AHI server with the brain's own sign-in (Claude's provider home), then open it in the browser. */
  async openAhi(){const url=await this.ensureAhi();await this.openExternal(url);return this.snapshot();}
  /** Start the bundled AHI server (or adopt the one already running for this home); resolves to its local URL. */
  /** signal: cancels a start in progress (Quit); the server it spawned is stopped and nothing is retried. */
  async ensureAhi({signal}={}){return this.exclusive('open',async()=>{
    for(let tries=1;;tries++)try{
      const url=await this.openHome(signal);
      // Our own server, started with the key that setup.json names. Not one that another AHI had running already.
      if(this.state.vaultKeyOwed&&this.state.vaultKey&&this.ahiChild){delete this.state.vaultKeyOwed;this.keyAgain=false;await this.save().catch(()=>{});}
      return url;
    }catch(e){if(!e.moved||tries>=5||signal?.aborted)throw e;} // another AHI was at it: look again
  });}
  /** What the server is told of the brains' programs. Never linked = not named, so AHI does not call it signed out. */
  async brainEnv(){const c=await this.cli('claude'),ai=this.state.providers;return {home:c.home,bin:ai.claude?.linked||ai.claude?.status==='verified'?c.args[0]||c.command:null,binDir:path.dirname(this.node),codex:ai.codex?.program||null};}
  async openHome(signal){
    if(!this.ahi)throw Error(t(this.language,'err.noBundledAhi'));
    if(!this.state.completed)throw Error(t(this.language,'err.finishFirst'));
    const managed=await this.managed(),root=await this.root();
    if(this.state.providers[this.main]?.status!=='verified')throw Error(t(this.language,'err.needAi'));
    // An npm install whose entry point is JavaScript is handed over as that file; the server runs it with its own Node.
    const claude=await this.brainEnv();
    // Once remote access is set up, AHI's links and sign-in pages use the remote address instead of localhost.
    const r=this.state.remote||{};
    const appUrl=r.hostname&&['configured','running','stopped'].includes(r.stage)?`https://${r.hostname}`:null;
    const log=line=>runtime.logLine(managed,line);
    // No sign-in file, and no update half done that may still put it back: say so before an update begins. Its own failure
    // would be blamed on the new version, and a file put back by the owner later would meet a home in the middle of one.
    const noKey=()=>Error(t(this.language,'signin.noKey')),ahead=await homeUpdate.versionOf(this.ahi.serverDir);
    if(!await this.ownerToken()&&!['recover','newer'].includes((await homeUpdate.stage({managed,version:ahead})).at))throw noKey();
    const plan=await this.bringHomeUp({managed,log}),unchanged=async()=>homeMark(await homeUpdate.stage({managed,version:plan.version}))===plan.mark;
    // Read once the home is settled, and again after a way back: both may just have put the owner's key or settings back.
    // The key only proves the server on the port is this home's (runtime.start never sends it).
    const read=async()=>{const extra={...await this.voiceEnv(),...(appUrl?{AHI_APP_URL:appUrl}:{})},settings=await homeUpdate.readSettings(managed,{serverDir:this.ahi.serverDir,kept:this.ahi.kept,log});return {extra,settings,token:await this.ownerToken(),envId:this.envId(extra,settings)};};
    let given=await read();
    // The server reads these only when it starts: if they changed since this Setup started it (a voice key saved
    // after AHI opened, remote access set up), restart it.
    if(this.ahiChild&&this.ahiEnvId!==given.envId)await this.stopAhi();
    // Ownership is recorded the moment a server is spawned, so a Quit during a slow start still stops it.
    let spawned=null;const onSpawn=child=>{spawned=this.ahiChild=child;this.ahiEnvId=given.envId;this.ahiGiven=given;child.on?.('message',m=>{if(m?.type==='ahi:open-setup'&&['models','voice','talk'].includes(m.screen))this.openScreen?.(m.screen);});};
    const once=async()=>{
      try{const r=await runtime.start({node:this.node,serverDir:plan.serverDir,cwd:plan.cwd,window:!!this.openScreen,pending:plan.updating,managed,root,port:this.ahi.port,claude,extra:given.extra,settings:given.settings,vaultKey:this.state.vaultKey,here:this.ahi.env,token:given.token,signal,onSpawn,unchanged,lang:this.language});if(spawned&&!r.child&&this.ahiChild===spawned)this.ahiChild=null;return r;} // no child: ours lost the home to another AHI's, and is gone
      catch(e){if(spawned&&this.ahiChild===spawned)this.ahiChild=null;await log(`AHI could not start: ${e.message}`);throw e;} // a failed start stopped (or never ran) it
    };
    // Every failed start is on record, and one stale lock (a server killed without cleaning up) costs one retry. Not on an
    // update's first start: what that server left half done is put back, never opened again.
    const start=async()=>{
      try{return await once();}catch(e){
        if(signal?.aborted||e.moved||plan.updating||!await runtime.clearStaleLock(managed))throw e;
        await log('Cleared a stale server lock; trying once more.');
        return once();
      }
    };
    let s;
    try{s=await start();}catch(e){
      // The first start after an update, and the new version itself is what failed: back to the version that worked. Its
      // server was not let go yet, so the home holds nothing of the owner's since the backup.
      if(!plan.updating||signal?.aborted||e.code==='computer'||e.code==='cancelled')throw e;
      const free=await this.ownHome(managed,async()=>!await unchanged());
      try{
        if(!free||!await unchanged())throw Object.assign(e,{moved:true}); // another AHI here has done something about it meanwhile
        this.heldUpdate=held(await homeUpdate.rollback({managed,attempt:plan.updating,reason:e.code||'start',log}));
        plan.mark=homeMark(await homeUpdate.stage({managed,version:plan.version}));
      }catch(stuck){throw this.updateStop(stuck);}finally{await free?.();}
      Object.assign(plan,{updating:false},await this.previousServer());given=await read();
      if(!given.token)throw noKey();
      if(plan.serverDir===this.ahi.serverDir)throw Error(t(this.language,'update.undoneReinstall',{to:this.heldUpdate.to}));
      s=await start();
    }
    if(plan.updating&&s.child){
      // On record first, then open to the owner. If that fails the server stops, having taken nothing: the next open goes on
      // from here, and a later version may still put the home back.
      try{await homeUpdate.commit({managed,attempt:plan.updating,kept:this.ahi.kept,log});await runtime.letGo(s.child,{managed,port:this.ahi.port,token:given.token});}
      catch(e){await log(`The update could not be recorded as finished (${e.message}): AHI was stopped.`);await this.stopAhi();throw Object.assign(Error(t(this.language,'update.notFinished')),{code:'computer'});}
    }
    this.ahiUrl=s.url;
    return s.url;
  }
  /** The server this app carries for an update that fails: the last public release's own (scripts/stage-previous.cjs).
   * It runs where it always ran, in the app's server folder: its conversations' working memory is filed under that. */
  async previousServer(){const dir=path.join(this.ahi.serverDir,'previous');return await exists(path.join(dir,'dist','index.js'))?{serverDir:dir,cwd:this.ahi.serverDir}:null;}
  /** This home for ourselves alone, until the returned function is called (ahi-runtime.cjs own). */
  async ownHome(managed,settled){return runtime.own({managed,port:this.ahi.port,token:await this.ownerToken(),lang:this.language,waitMs:this.ahi.ownWait,settled});}
  /** Why AHI may not start now, in the owner's words: the home is not whole yet, or another program is using it. */
  updateStop(e){
    if(!(e instanceof homeUpdate.UpdateError))return e;
    return Object.assign(Error(t(this.language,{'in-use':'start.olderCopy','no-space':'update.putBackSpace',newer:'update.newerHome'}[e.code]||'update.putBackStuck')),{code:'computer'});
  }
  /**
   * Before a server opens this home: finish anything an update left open, then bring the home to this app's version
   * (home-update.cjs), backed up first. Resolves to the server to start, the id of the update this start is
   * the first of (else false), and the home's mark it was chosen for.
   * Nothing of the home is read before this that a cut-off update could have damaged. Another AHI still using this home
   * is stopped first, or this start is refused: two never share one home. Looking changes nothing; whatever does is done
   * only while the home is ours, after looking again. */
  async bringHomeUp({managed,log}){
    const {serverDir,port,kept}=this.ahi,version=await homeUpdate.versionOf(serverDir),previous=await this.previousServer();
    this.heldUpdate=null;
    const look=async()=>{const now=await homeUpdate.stage({managed,version});mark=homeMark(now);if(now.at==='newer')throw new homeUpdate.UpdateError('newer');return now;};
    // With no older server to go back to, every start tries a held update again.
    const nothingToDo=({at})=>at==='none'||(at==='held'&&!!previous),settled=async()=>nothingToDo(await look());
    let r=null,free=null,mark=null;
    try{
      while(!r){
        const {at}=await look(),changes=!nothingToDo({at});
        if(changes)await this.stopAhi();
        const token=await this.ownerToken(),running=!this.ahiChild&&version&&token&&await runtime.serves({port,home:runtime.homeId(managed),token});
        if(changes)free=await this.ownHome(managed,settled);
        // A server of another version than the one to run here; or settings an installer kept, and nothing running that has them.
        else if(running?!running.waiting&&(running.version===version)===(at==='held'):at==='none'&&!this.ahiChild&&(await homeUpdate.keptCopies(kept)).length)free=await this.ownHome(managed);
        if(free){
          if(!previous)await homeUpdate.release({managed});
          r=await homeUpdate.prepare({managed,serverDir,kept,version,setupFile:this.file,log});
        }else{
          const now=await look(); // not what it was a moment ago: another AHI is at it, start over
          if(nothingToDo(now))r={updating:false,held:now.at==='held'?now.j:null};
        }
      }
    }catch(e){
      if(!(e instanceof homeUpdate.UpdateError)||e.blocked||['in-use','newer'].includes(e.code))throw this.updateStop(e);
      r={updating:false,held:{to:version,error:e.code}};
    }finally{if(free){await look().catch(()=>{});await free();}}
    if(!r.held)return {serverDir,version,mark,updating:r.updating};
    this.heldUpdate=held(r.held);
    if(!previous)throw Error(t(this.language,r.held.error==='no-space'?'update.noSpace':'update.undoneReinstall',{to:version}));
    return {...previous,version,mark,updating:false};
  }
  /** Try a held update again: the next start migrates afresh. Never during an open, and only once the home is ours. */
  async retryUpdate(){return this.exclusive('open',async()=>{
    const managed=await this.managed();
    await this.stopAhi();
    const free=await this.ownHome(managed);
    try{await homeUpdate.release({managed});}finally{await free();}
    return this.snapshot();
  });}
  /** The owner's own sign-in key, read from this home's users file, so the AHI window opens signed in. Never logged,
   * never shown, never sent anywhere but this computer's own AHI server. */
  async ownerToken(){
    try{const users=JSON.parse(await fs.readFile(path.join(await this.managed(),'state','users.json'),'utf8'));return users.find(u=>u.admin&&typeof u.token==='string')?.token||null;}catch{return null;}
  }
  /** Start AHI when the owner logs in: on unless they turned it off. */
  get startAtLogin(){return this.state.startAtLogin!==false;}
  /** The owner's language: chosen in setup, then followed from AHI's Settings (main.cjs). */
  get language(){return isLang(this.state.language)?this.state.language:systemLang(this.systemLanguages);}
  async setLanguage(lang){if(!isLang(lang)||lang===this.state.language)return false;this.state.language=lang;await this.save();return true;}
  async setStartAtLogin(on){this.state.startAtLogin=!!on;await this.save();}
  async invoke(method,arg){
    switch(method){
      case 'load':return this.snapshot();case 'steps':return this.stepByStep();case 'sign-up':if(!this.canSignUp||this.state.root)throw Error(t(this.language,'err.unknownAction'));return this.openSignUp();case 'vault-copy':return this.saveVaultKey();case 'vault-retry':return this.retryVaultKey();case 'language':return this.language;case 'patch':return this.patch(arg);case 'navigate':return this.navigate(arg);case 'folder':return this.prepareFolder();case 'install':return this.installTool(arg);case 'tool':return this.checkTool(arg);case 'login':return this.login(arg);case 'verify':return this.verifyProvider(arg);case 'voice':return this.saveVoice(arg);case 'complete':return this.complete();case 'open-ahi':return this.openAhi();case 'retry-update':return this.retryUpdate();case 'token-saved':this.freshToken=null;return this.snapshot();
      case 'external':{const allowed=[...Object.values(providers).map(p=>p.guide),...Object.values(voices).map(v=>v.guide),'https://dash.cloudflare.com/sign-up','https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/'];if(!allowed.includes(arg))throw Error(t(this.language,'err.unknownGuide'));await this.openExternal(arg);return {};}
      default:if(this.signUp&&String(method).startsWith('signup:'))return this.signUp.invoke(method.slice(7),arg);
        throw Error(t(this.language,'err.unknownAction'));
    }
  }
}
module.exports={SetupService,STEPS};
