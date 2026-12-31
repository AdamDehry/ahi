// The key AHI locks its owner's accounts with: mail, banks, connected apps and the vault's records (src/vault/crypto.ts
// reads it). It is made once, outside the AHI folder, so a copy of that folder does not carry it along; whoever has both
// can read them. It is never replaced, never logged, and never in what a screen gets: only where it is.
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {flushDir}=require('./system.cjs');
const WHOLE=/^[0-9a-fA-F]{64}$/;
const place=home=>path.join(home,'.config','ahi','vault','vault.key');
/** The key itself, or null where it is not one the server would take. */
async function read(file){
  try{
    const s=await fs.lstat(file);if(!s.isFile()||(process.platform!=='win32'&&s.mode&0o077))return null;
    const key=(await fs.readFile(file,'utf8')).trim();return WHOLE.test(key)?key:null;
  }catch{return null;}
}
/** Windows: nobody but this user. */
async function ownOnly(runner,target,home,rights){return (await runner('icacls.exe',[target,'/inheritance:r','/grant:r',`${os.userInfo().username}:${rights}`],{home})).code===0;}
/** The owner's key: the one that is there, or a new one. Null when there is none that is safe to use; what is there stays as it is. */
async function keyFor({home,runner}){
  const file=place(home),dir=path.dirname(file);
  const there=await fs.lstat(file).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;});
  if(there)return await read(file)?file:null;
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  if(process.platform==='win32'){if(!await ownOnly(runner,dir,dir,'(OI)(CI)F'))return null;}
  else await fs.chmod(dir,0o700);
  const temp=path.join(dir,`new-${crypto.randomUUID()}`);
  try{
    const h=await fs.open(temp,'wx',0o600);
    try{await h.writeFile(crypto.randomBytes(32).toString('hex')+'\n');await h.sync();}finally{await h.close();}
    // Under its name only whole, and only where nothing has that name.
    await fs.link(temp,file).catch(e=>{if(e.code!=='EEXIST')return fs.copyFile(temp,file,fs.constants.COPYFILE_EXCL).catch(x=>{if(x.code!=='EEXIST')throw x;});});
  }finally{await fs.rm(temp,{force:true});}
  await flushDir(dir);
  return await read(file)?file:null;
}
/** The owner's own copy, where they said: the same file, so putting it back is putting it back. Only ever a new file: what
 * has that name may be the one copy of another key. True when nobody else can read it; a USB stick may know no rights. */
async function copyTo(key,file,{runner}={}){
  if(!WHOLE.test(key||''))throw Error('key');
  const h=await fs.open(file,'wx',0o600);
  try{await h.writeFile(key+'\n');await h.sync();}
  catch(e){await h.close();await fs.unlink(file).catch(()=>{});throw e;} // this very file, begun just now
  await h.close();
  if(process.platform==='win32')return !!runner&&ownOnly(runner,file,path.dirname(file),'F').catch(()=>false);
  await fs.chmod(file,0o600).catch(()=>{});
  return fs.stat(file).then(s=>!(s.mode&0o077),()=>false);
}
module.exports={keyFor,read,copyTo,ownOnly,place};
