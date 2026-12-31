// Builds the small key program of Hold to talk (native/) with the compiler of the system the installer is made on.
const {spawnSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const NAME={darwin:'hold-key',win32:'hold-key.exe'}; // Linux has none: hold to talk is not offered there
const ARCH={arm64:'arm64',x64:'x86_64'};
/** [command, arguments] to try in turn. */
const compilers=(platform,arch,source,out)=>platform==='darwin'
  ?[['cc',['-O2','-Wall','-Werror','-arch',ARCH[arch],'-mmacosx-version-min=12.0','-framework','ApplicationServices','-o',out,source]]]
  :['gcc','clang'].map(cc=>[cc,['-O2','-Wall','-static',...(cc==='gcc'?['-s']:[]),'-o',out,source,'-luser32']]);
function build(platform,arch,dir){
  const name=NAME[platform];if(!name)return null;
  const out=path.join(dir,name),source=path.resolve(__dirname,`../native/hold-key-${{darwin:'mac',win32:'win'}[platform]}.c`),said=[];
  fs.rmSync(out,{force:true});
  for(const [command,args] of compilers(platform,arch,source,out)){
    const r=spawnSync(command,args,{encoding:'utf8'});
    if(r.status===0&&fs.existsSync(out)){fs.chmodSync(out,0o755);return out;}
    said.push(`${command}: ${r.error?.message||r.stderr}`);
  }
  throw Error(`The key program of Hold to talk could not be built.\n${said.join('\n')}`);
}
module.exports={build,NAME};
