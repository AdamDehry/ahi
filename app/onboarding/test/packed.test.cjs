const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {minimatch}=require('minimatch');
const {named}=require('../scripts/after-pack.cjs');
const afterPack=require('../scripts/after-pack.cjs');
const app=path.resolve(__dirname,'../..'),rules=require('../package.json').build.extraResources;
/** Does the installer take this file of the server along? By the same rules it is built with. */
const packed=rel=>rules.some(r=>{const at=path.relative(path.resolve(__dirname,'..',r.from),path.join(app,rel)).split(path.sep).join('/');if(!r.to.startsWith('ahi-server')||at.startsWith('..'))return false;const f=r.filter||['**/*'];return at===''||(f.some(x=>x[0]!=='!'&&minimatch(at,x,{dot:true}))&&!f.some(x=>x[0]==='!'&&minimatch(at,x.slice(1),{dot:true})));});
test('every script, hook and setting of the server is in the installer, but for the two that only make a release',()=>{
  const left=[];for(const d of ['scripts','hooks','config'])for(const e of fs.readdirSync(path.join(app,d),{recursive:true,withFileTypes:true}))if(e.isFile()&&!String(e.parentPath).includes('__pycache__')){const rel=path.relative(app,path.join(e.parentPath,e.name)).split(path.sep).join('/');if(!packed(rel))left.push(rel);}
  assert.deepEqual(left.sort(),['scripts/check-sync-conflicts.mjs','scripts/skills-bundle.mjs']);
});
test('the build stops when a file the server names did not come along',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'packed-')),server=path.join(dir,'ahi-server'),put=(f,t)=>{fs.mkdirSync(path.dirname(path.join(server,f)),{recursive:true});fs.writeFileSync(path.join(server,f),t);},context={appOutDir:dir,packager:{getResourcesDir:d=>d}};
  put('dist/index.js','const a = join(ROOT, "scripts/engine.mjs"), b = agentScript("search.mjs"), users = "../config/users.json";');put('scripts/engine.mjs','const jail = join(top, "scripts/jail.py"); import("./rules.mjs");');put('scripts/search.mjs','');
  assert.deepEqual([...named(server).keys()].sort(),['scripts/engine.mjs','scripts/jail.py','scripts/rules.mjs','scripts/search.mjs']);
  await assert.rejects(afterPack(context),/scripts\/jail\.py \(named in scripts.engine\.mjs\)[\s\S]*scripts\/rules\.mjs/);
  put('scripts/jail.py','');put('scripts/rules.mjs','');await afterPack(context);
  fs.rmSync(dir,{recursive:true});
});
