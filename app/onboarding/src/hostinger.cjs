// The few Hostinger calls a sign-up needs, and no others: there is no way here to buy a server, to recreate, stop,
// reset or delete one, or to read bills. The owner's token can do all of that, so it lives in this object's memory
// only: never on disk, in a log, in an error or in what the screens are told.
const API='https://developers.hostinger.com/api/vps/v1';
const ALLOWED=[
  ['GET',/^\/virtual-machines$/],['GET',/^\/virtual-machines\/\d+$/],['POST',/^\/virtual-machines\/\d+\/setup$/],
  ['GET',/^\/templates$/],['GET',/^\/data-centers$/],
  ['POST',/^\/post-install-scripts$/],['DELETE',/^\/post-install-scripts\/\d+$/],
];
class HostingerError extends Error{constructor(code,detail=''){super(`Hostinger: ${code}`);this.code=code;this.detail=detail;}}
class Hostinger{
  #token;
  constructor(token,{fetcher=fetch,api=API,timeout=20000}={}){
    const clean=typeof token==='string'?token.trim():'';
    if(!/^[\w.|~+/=-]{16,512}$/.test(clean))throw new HostingerError('token-shape');
    this.#token=clean;this.fetcher=fetcher;this.api=api;this.timeout=timeout;
  }
  async call(method,path,body){
    if(!ALLOWED.some(([m,p])=>m===method&&p.test(path)))throw new HostingerError('not-allowed');
    let r;
    try{r=await this.fetcher(this.api+path,{method,redirect:'error',signal:AbortSignal.timeout(this.timeout),headers:{Authorization:`Bearer ${this.#token}`,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});}
    catch{throw new HostingerError('unreachable');}
    if(r.status===401||r.status===403)throw new HostingerError('token-refused');
    if(r.status===429)throw new HostingerError('busy');
    const answer=await r.json().catch(()=>null);
    // Hostinger's own words help the owner; nothing of the request is in them, but a token never gets through anyway.
    if(!r.ok)throw new HostingerError(r.status>=500?'unreachable':'refused',String(answer?.message||'').replaceAll(this.#token,'…').slice(0,200));
    if(answer===null)throw new HostingerError('unreachable');
    return answer;
  }
  servers(){return this.call('GET','/virtual-machines');}
  server(id){return this.call('GET',`/virtual-machines/${Number(id)}`);}
  templates(){return this.call('GET','/templates');}
  dataCenters(){return this.call('GET','/data-centers');}
  addScript(name,content){return this.call('POST','/post-install-scripts',{name,content});}
  removeScript(id){return this.call('DELETE',`/post-install-scripts/${Number(id)}`);}
  /** Only ever on a server that was never set up, looked at again the moment before. */
  async setUp(id,plan){
    const now=await this.server(id);
    if(now.state!=='initial')throw new HostingerError('not-new');
    return this.call('POST',`/virtual-machines/${Number(id)}/setup`,plan);
  }
}
/** The servers as the owner is asked about them. fresh = never set up, so nothing on it can be lost. */
const seen=vm=>({id:vm.id,name:String(vm.hostname||`#${vm.id}`),plan:vm.plan||null,fresh:vm.state==='initial'&&vm.actions_lock!=='locked',state:vm.state,cpus:vm.cpus||null,memoryMb:vm.memory||null});
/** Plain Ubuntu 24.04: no panel and no app on top of it. */
const plainUbuntu=list=>list.find(x=>/^ubuntu\s*24\.04(\s*(lts|\(?64.?bit\)?))*$/i.test(String(x.name).trim()));
/** The server's own place when it has one, else one on the owner's continent, else the first. */
function nearest(centers,own,zone=Intl.DateTimeFormat().resolvedOptions().timeZone||''){
  if(own)return own;
  const want=/^America\/(Sao|Argentina|Bogota|Lima|Santiago|Recife|Fortaleza|Bahia|Manaus)/.test(zone)?/south america/i:/^(America|US|Canada)\//.test(zone)?/north america/i:/^(Europe|Africa|Atlantic)\/|^Asia\/(Jerusalem|Tel_Aviv|Beirut|Amman|Nicosia|Istanbul)/.test(zone)?/europe/i:/^(Asia|Australia|Pacific|Indian)\//.test(zone)?/asia/i:/./;
  return (centers.find(c=>want.test(String(c.continent||'')))||centers[0])?.id;
}
module.exports={Hostinger,HostingerError,seen,plainUbuntu,nearest,ALLOWED};
