// Carry the last public release's own server inside the new one (<server>/previous): if an update cannot finish on an
// owner's computer, AHI goes back to it, on data put back as that version left it (src/home-update.cjs). Built from
// its release tag, so it is exactly what the owner had. Run after the app's own build, before packaging.
//   node scripts/stage-previous.cjs            the release named in app/package.json "previousRelease"
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const app=path.resolve(__dirname,'../..'),repo=path.resolve(app,'..'),out=path.join(app,'previous');
const version=require(path.join(app,'package.json')).previousRelease,tag=`v${version}`;
const git=(...args)=>execFileSync('git',['-C',repo,...args],{maxBuffer:256*1024*1024});
const npm=(args,cwd)=>execFileSync('npm',args,{cwd,stdio:'inherit',shell:process.platform==='win32'});
/** Its packages: the ones already installed here when the lockfile is the same, else its own. */
function packages(dir,from){
  const same=JSON.stringify(lock(path.join(dir,'package-lock.json'),true))===JSON.stringify(lock(path.join(from,'package-lock.json'),true));
  if(same&&fs.existsSync(path.join(from,'node_modules','typescript')))fs.symlinkSync(path.join(from,'node_modules'),path.join(dir,'node_modules'),'junction');
  else npm(['ci','--no-audit','--no-fund','--include=dev'],dir);
}
// The long form of the folder's name: Windows may give a short one (RUNNER~1), and vite refuses to build under it.
const work=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'ahi-previous-')));
try{
  try{git('rev-parse','--verify','-q',`${tag}^{commit}`);}catch{git('fetch','--depth=1','origin',`refs/tags/${tag}:refs/tags/${tag}`);} // a shallow CI checkout
  execFileSync('tar',['-x','-C',work],{input:git('archive',tag,'app')});
  const old=path.join(work,'app'),web=path.join(old,'web');
  const samePackages=JSON.stringify(lock(path.join(old,'package-lock.json')))===JSON.stringify(lock(path.join(app,'package-lock.json')));
  packages(old,app);packages(web,path.join(app,'web'));
  const env={...process.env};delete env.NODE_ENV;
  const run=(cwd,bin,...args)=>execFileSync(process.execPath,[path.join(cwd,'node_modules',...bin),...args],{cwd,env,stdio:'inherit'});
  run(old,['typescript','bin','tsc']);
  run(web,['vite','bin','vite.js'],'build','--logLevel','error');
  fs.rmSync(out,{recursive:true,force:true});
  for(const part of ['dist','web/dist','public','config','hooks','scripts','package.json'])if(fs.existsSync(path.join(old,part)))fs.cpSync(path.join(old,part),path.join(out,part),{recursive:true});
  // Same packages: it finds them in the new server's node_modules, one folder up. Different: it carries its own.
  if(!samePackages){fs.copyFileSync(path.join(old,'package-lock.json'),path.join(out,'package-lock.json'));npm(['ci','--omit=dev','--no-audit','--no-fund'],out);}
  console.log(`Staged AHI ${version} as the version an update can go back to${samePackages?'':' (with its own packages)'}.`);
}finally{fs.rmSync(work,{recursive:true,force:true});}
/** What gets installed (dev = build tools too), whatever the app's own version number says. */
function lock(file,dev=false){const {packages:p}=JSON.parse(fs.readFileSync(file,'utf8'));return Object.entries(p).filter(([k,v])=>k&&(dev||!v.dev)).map(([k,v])=>[k,v.version]);}
