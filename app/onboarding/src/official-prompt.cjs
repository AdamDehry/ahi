// A provider's own sign-in program, run on a server that has no screen, with its own words shown to the owner and the
// owner's own keys passed to it. The program is the official one, unchanged, and signs in with its own provider: what
// passes through here is held for as long as the program runs, and never written, logged or read for meaning.
const {spawn}=require('node:child_process');
const {quoteSh,cleanEnv}=require('./system.cjs');
const LIMIT=16384,FORGET_MS=2*60000; // long enough to read why it ended
/** What a person would read: no colours, no hidden links, a line that was drawn again only once. */
function plain(raw){
  return raw.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g,'').replace(/\x1b[[(][0-9;?]*[ -/]*[@-~]?/g,'').replace(/\r\n/g,'\n').replace(/[^\n]*\r(?!\n)/g,'').replace(/[\x00-\x09\x0b-\x1f\x7f]/g,'');
}
class OfficialPrompt{
  constructor({command,args,home,env={},launch=spawn,maxMs=20*60000,forgetMs=FORGET_MS}){
    this.raw='';this.running=true;this.code=null;
    const e={...cleanEnv(home),...env,TERM:'xterm-256color'};delete e.CI;delete e.NO_COLOR;
    // A wide line, so an address is never broken in two. stdin is the only way in, and only while it runs.
    this.child=launch('/usr/bin/script',['-qfec',`stty cols 500 rows 50; exec ${[command,...args].map(quoteSh).join(' ')}`,'/dev/null'],{cwd:home,env:e,stdio:['pipe','pipe','ignore'],detached:true});
    const over=code=>{if(!this.running)return;this.running=false;this.code=code;clearTimeout(this.timer);this.timer=setTimeout(()=>{this.raw='';},forgetMs);this.timer.unref?.();};
    this.child.stdout.on('data',d=>{this.raw=(this.raw+d.toString()).slice(-LIMIT);});
    this.child.stdin.on('error',()=>{});
    this.child.once('error',()=>over(-1));this.child.once('close',code=>over(code));
    this.timer=setTimeout(()=>this.stop(),maxMs);this.timer.unref?.();
  }
  view(){return {running:this.running,text:plain(this.raw).trimStart()};} // one that ended by itself still says why, for a little while
  type(keys){
    if(!this.running)return false;
    if(typeof keys!=='string'||!keys||keys.length>4096||/[\x00-\x07\x0e-\x1a\x1c-\x1f]/.test(keys.replace(/\x03/g,'')))throw Error('keys');
    this.child.stdin.write(keys.replace(/\n/g,'\r'));return true;
  }
  stop(){if(this.running){try{process.kill(-this.child.pid,'SIGTERM');}catch{this.child.kill();}}this.raw='';}
}
module.exports={OfficialPrompt,plain,FORGET_MS};
