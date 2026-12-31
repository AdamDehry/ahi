// The app's own Hold to talk, by itself, for talk-smoke.cjs. It runs on Linux as if on Windows, with a stand-in for the key program.
Object.defineProperty(process,'platform',{value:process.env.TALK_PLATFORM});
const {app,safeStorage,systemPreferences}=require('electron');
if(process.env.TALK_PLATFORM!=='linux')systemPreferences.getMediaAccessStatus??=()=>'granted'; // Linux has no such call, and must do without it
const dir=process.env.TALK_DIR;
app.setPath('userData',dir);
app.whenReady().then(async()=>{
  safeStorage.setUsePlainTextEncryption?.(true);
  const {createTalk}=require('../src/talk/desktop.cjs');
  const here=()=>process.env.TALK_HOME==='1'?{url:process.env.TALK_AHI,proven:true,code:async()=>'GOOD-CODE'}:null;
  globalThis.talk=createTalk({dir,runtime:dir,language:()=>process.env.TALK_LANG,here,canOpenVoice:()=>true,openVoice:async()=>{},onSwitch:async()=>{},log:l=>console.error(l)});
  globalThis.talk.open();
});
app.on('window-all-closed',()=>{});
