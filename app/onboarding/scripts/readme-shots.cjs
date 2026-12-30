// Captures the README's AHI Setup screenshots: the four screens as they are drawn (ui/signup.js), over the loopback
// preview (scripts/preview.cjs) with a made-up owner. Nothing is installed and no account is connected.
// Usage: [CHROMIUM_PATH=<chromium>] node scripts/readme-shots.cjs [output dir]   (default: the repo's docs/images)
const fs=require('node:fs/promises');
const path=require('node:path');
const {start}=require('./preview.cjs');
const {SignUp}=require('../src/signup.cjs');
async function main(){
  const {chromium}=require('playwright-core');
  const output=path.resolve(process.argv[2]||path.join(__dirname,'../../../docs/images'));await fs.mkdir(output,{recursive:true});
  const data=path.resolve(__dirname,`../.tmp/readme-${Date.now()}`);
  const {server,service}=await start({port:0,dataDir:data,quiet:true});
  const up=new SignUp(service);await up.init();await up.you({owner:'Alex',language:'en'});
  const base=up.view(),on=base.ais.map(a=>a.id==='claude'?{...a,on:true,main:true}:a);let now={};
  const snapshot=service.snapshot.bind(service),invoke=service.invoke.bind(service);
  service.snapshot=()=>({...snapshot(),preview:false,signUp:true});
  service.invoke=async(method,arg)=>method==='signup:load'?{...base,folder:'/Users/alex/AHI',where:{...base.where,serverOffered:true},...now}:invoke(method,arg);
  let browser;
  try{
    browser=await chromium.launch({headless:true,args:['--no-sandbox'],executablePath:process.env.CHROMIUM_PATH||undefined});
    const page=await browser.newPage({viewport:{width:760,height:820},deviceScaleFactor:1.5,reducedMotion:'reduce'});
    const shot=async(name,view)=>{now=view;await page.goto(`http://127.0.0.1:${server.address().port}`);await page.waitForSelector(`[data-screen="${view.screen}"]`);await page.waitForTimeout(400);await page.screenshot({path:path.join(output,`setup-${name}.png`)});console.log('setup-'+name);};
    await shot('1-you',{screen:'you'});
    await shot('2-where',{screen:'where'});
    await shot('3-ais',{screen:'ais',where:{...base.where,chosen:'computer'},folderReady:true,ais:on,canFinish:true});
    await shot('4-ready',{screen:'ready',where:{...base.where,chosen:'computer'},folderReady:true,ais:on,canFinish:true,finished:true,vaultKey:true,canSave:true});
  }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));await fs.rm(data,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
