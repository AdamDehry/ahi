/* Hold to talk in real windows, with a made-up microphone, key and AHI: turned on, held, sent, answered out loud, also while
   the answer is still being made, cancelled, stopped with Escape, kept when AHI is away. Pictures go to the folder given. Usage: node scripts/talk-smoke.cjs [folder] */
const {_electron}=require('@playwright/test');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');
const fs=require('node:fs'),http=require('node:http'),os=require('node:os'),path=require('node:path');
const out=path.resolve(process.argv[2]||path.join(os.tmpdir(),'ahi-talk-shots'));fs.mkdirSync(out,{recursive:true});
const until=async(ok,what,ms=12000)=>{for(const end=Date.now()+ms;Date.now()<end;await new Promise(r=>setTimeout(r,40))){const v=await ok();if(v)return v;}throw Error(`never: ${what}`);};
const probe=file=>JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=codec_name','-show_entries','packet=pts_time','-of','json',file]));
async function main(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ahi-talk-smoke-')),apps=[];let log='';
  const tone=path.join(root,'tone.ogg');execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','sine=frequency=300:duration=2.5','-c:a','libopus',tone]);
  // The stand-in AHI
  const ahi={listen:true,live:null,now:null,broke:[],away:false,notes:[],heard:[],answers:[]};
  const server=http.createServer((q,s)=>{const got=[];q.on('data',b=>got.push(b));q.on('end',()=>{
    if(ahi.away)return q.socket.destroy();
    const body=Buffer.concat(got),url=new URL(q.url,'http://x'),json=v=>{s.setHeader('content-type','application/json');s.end(JSON.stringify(v));};
    if(url.pathname==='/app/session/code')return json({key:'ahd_test',user:{userId:'alex',name:'Alex'}});
    if(url.pathname==='/ui/aloud/about')return json({agent:{id:'michael',name:'Michael'},listen:ahi.listen,speak:ahi.listen});
    if(url.pathname==='/ui/voice-send'){const id=/talk-[0-9a-f-]{36}/.exec(body.toString('latin1'))[0],from=body.indexOf(Buffer.from([0x1a,0x45,0xdf,0xa3]));ahi.notes.push({id,sound:body.subarray(from,body.indexOf('\r\n--',from))});ahi.now=ahi.live??ahi.now;ahi.answers.push(ahi.live?{id:`l-${id}`,note:id,sec:0,rate:24000}:{id:`a-${id}`,note:id,sec:5,parts:2});return json({ok:true,taken:true});}
    if(url.pathname==='/ui/aloud')return json({answers:ahi.answers.splice(0),waiting:[]});
    if(url.pathname.startsWith('/ui/aloud/audio/')){s.setHeader('content-type','audio/ogg');return s.end(fs.readFileSync(tone));}
    if(url.pathname.startsWith('/ui/aloud/live/')){s.setHeader('content-type','text/event-stream');return ahi.now(s,Number(url.searchParams.get('from')));}
    if(url.pathname==='/ui/aloud/broke'){ahi.broke.push(JSON.parse(body).sec);ahi.answers.push({id:'note',note:JSON.parse(body).id.slice(2),sec:2.5});}
    if(url.pathname==='/ui/aloud/played')ahi.heard.push(JSON.parse(body).heard);
    json({ok:true});
  });});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
  const launch=async(dir,{platform,lang='en',home='1'})=>{const app=await _electron.launch({args:[path.join(__dirname,'talk-smoke-main.cjs'),'--no-sandbox','--ozone-platform=headless','--disable-gpu','--use-fake-device-for-media-stream'],env:{...process.env,TALK_DIR:dir,TALK_AHI:base,TALK_PLATFORM:platform,TALK_LANG:lang,TALK_HOME:home}});apps.push(app);app.process().stderr.on('data',b=>{log+=b;});app.process().once('exit',(c,sig)=>{log+=`\n[ended: ${sig||c}]\n`;});return app;};
  async function open(name,{platform='win32',lang='en',home='1'}={}){
    const dir=path.join(root,name);fs.mkdirSync(dir);const keys=path.join(dir,'keys');fs.writeFileSync(keys,'');
    // Says each word that is written to a file.
    fs.writeFileSync(path.join(dir,platform==='win32'?'hold-key.exe':'hold-key'),`#!${process.execPath}
const fs=require('fs');if(process.argv[2]!=='watch'){console.log(fs.existsSync(${JSON.stringify(path.join(dir,'refused'))})?'denied':'granted');process.exit();}
console.log('ready');let at=0;setInterval(()=>{const s=fs.readFileSync(${JSON.stringify(keys)},'utf8');if(s.length>at){process.stdout.write(s.slice(at));at=s.length;}},10);process.stdin.resume().on('end',()=>process.exit());`,{mode:0o755});
    const app=await launch(dir,{platform,lang,home});
    const page=await until(()=>app.windows().find(w=>w.url().endsWith('talk.html')),'the window');await page.setViewportSize({width:660,height:900}).catch(()=>{});
    const press=w=>fs.appendFileSync(keys,`${w}\n`),mark=()=>app.windows().find(w=>w.url().endsWith('mark.html')),says=async is=>(await mark()?.locator('#mark').getAttribute('data-is'))===is;
    const visible=()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('mark.html'))?.isVisible());
    return {app,page,press,mark,says,visible,dir,shot:n=>page.screenshot({path:path.join(out,`${n}.png`),fullPage:true})};
  }
  const step=s=>console.log(`ok  ${s}`);
  try{
    const w=await open('win');
    await w.page.waitForSelector('#switch[aria-checked=false]');await w.shot('off');
    assert.equal(w.mark(),undefined);step('off: no window for the microphone at all');
    await w.page.click('#switch');await until(async()=>/Hold Right Ctrl/.test(await w.page.textContent('#state')),'on');await w.shot('on');step('turned on with one click');
    w.press('down');await until(()=>w.says('recording'),'Listening');await until(w.visible,'the mark on the screen');assert.ok(await w.mark().locator('.dot').isVisible(),'the red dot');await w.mark().screenshot({path:path.join(out,'mark-listening.png')});
    await new Promise(r=>setTimeout(r,1800));w.press('up');await until(()=>ahi.notes.length===1,'the note');
    const file=path.join(root,'note.webm');fs.writeFileSync(file,ahi.notes[0].sound);const p=probe(file);
    assert.equal(p.streams[0].codec_name,'opus');const long=Number(p.packets.at(-1).pts_time);assert.ok(long>1.4&&long<4,`${long} s`);step(`held and let go: a whole recording of ${long.toFixed(1)} s arrived`);
    await until(()=>w.says('speaking'),'the answer');await w.mark().screenshot({path:path.join(out,'mark-answer.png')});await until(()=>ahi.heard.length===1,'heard');assert.deepEqual(ahi.heard,[true]);
    await until(async()=>!await w.visible(),'the mark gone');step('the answer was played to its end and AHI was told');
    w.press('down');await until(()=>w.says('recording'),'Listening');w.press('esc');w.press('up');await until(()=>w.says('none'),'gone');await new Promise(r=>setTimeout(r,400));assert.equal(ahi.notes.length,1);assert.deepEqual(fs.readdirSync(path.join(w.dir,'talk')),[]);step('Esc: nothing sent, nothing kept');
    w.press('down');await new Promise(r=>setTimeout(r,900));w.press('up');await until(()=>ahi.notes.length===2,'second');await until(()=>w.says('speaking'),'the answer');await new Promise(r=>setTimeout(r,600));
    await w.mark().click('#stop');await until(()=>ahi.heard.length===2,'stopped');assert.equal(ahi.heard[1],true);step('the stop button ends an answer');
    w.press('down');await new Promise(r=>setTimeout(r,700));w.press('up');w.press('down');await new Promise(r=>setTimeout(r,900));w.press('up');await until(()=>ahi.notes.length===4,'both');step('two presses right after each other: both arrive');
    await until(()=>ahi.heard.length===4,'both heard',15000);
    // Still being made: a second of it, nothing for a while, then the rest.
    const pcm=Buffer.alloc(96000);for(let i=0;i<48000;i++)pcm.writeInt16LE(Math.round(6000*Math.sin(i/12)),i*2);
    const event=(s,b)=>s.write(`data: ${b.toString('base64')}\n\n`),end=(s,how)=>s.end(`event: end\ndata: ${how}\n\n`),talk=async()=>{const n=ahi.notes.length;w.press('down');await new Promise(r=>setTimeout(r,700));w.press('up');await until(()=>ahi.notes.length===n+1,'the note');};
    const sound=async is=>(await w.mark().locator('#mark').getAttribute('data-sound'))===is,escapeIsOurs=()=>w.app.evaluate(({globalShortcut})=>globalShortcut.isRegistered('Escape'));
    let rest;ahi.live=(s,from)=>{assert.equal(from,0);event(s,pcm.subarray(0,48001));rest=()=>{event(s,pcm.subarray(48001));end(s,'whole');};}; // an odd number of bytes
    await talk();await until(()=>sound('sounding'),'it sounds');assert.ok(!ahi.answers.length);assert.ok(await w.mark().locator('.waves').isVisible(),'the speaker');const held=await escapeIsOurs();await w.mark().screenshot({path:path.join(out,'mark-live.png')});
    await until(()=>sound('waiting'),'it stands still');assert.equal(await escapeIsOurs(),false);assert.ok(await w.visible()&&await w.mark().locator('#stop').isVisible(),'with its stop button');assert.ok(!await w.mark().locator('.waves').isVisible());await w.mark().screenshot({path:path.join(out,'mark-waiting.png')});
    rest();await until(()=>sound('sounding'),'it goes on');await until(()=>ahi.heard.length===5,'heard');assert.equal(ahi.heard[4],true);await until(async()=>!await w.visible(),'the mark gone');assert.equal(await escapeIsOurs(),false);step(`an answer still being made plays as it comes, stands still, goes on (Escape ours while it sounds: ${held})`);
    ahi.live=s=>{event(s,pcm.subarray(0,48000));end(s,'cut');};await talk();ahi.live=null;await until(()=>ahi.broke.length===1,'broken off');assert.equal(ahi.broke[0],1);await until(()=>ahi.heard.length===6,'the finished note');assert.equal(ahi.heard[5],true);step('it breaks off: the finished note is played');
    ahi.live=s=>event(s,pcm);await talk();ahi.live=null;await until(()=>sound('sounding'),'it sounds');await new Promise(r=>setTimeout(r,400));await w.app.evaluate(()=>globalThis.talk.hush());await until(()=>ahi.heard.length===7,'stopped');assert.equal(ahi.heard[6],true);step('Escape stops it');
    ahi.away=true;w.press('down');await new Promise(r=>setTimeout(r,900));w.press('up');await until(()=>w.says('note'),'Kept');await w.mark().screenshot({path:path.join(out,'mark-kept.png')});
    await w.page.evaluate(()=>window.dispatchEvent(new Event('focus')));await w.page.waitForSelector('#notes li');await w.shot('kept');ahi.away=false;await until(()=>ahi.notes.length===8,'sent later',15000);step('AHI away: kept, listed, and sent by itself when it is back');
    const power=what=>w.app.evaluate(({powerMonitor},what)=>void powerMonitor.emit(what),what),kept=()=>fs.readdirSync(path.join(w.dir,'talk')).filter(f=>f.endsWith('.webm'));
    w.press('down');await until(()=>w.says('recording'),'Listening');await new Promise(r=>setTimeout(r,600));assert.equal(fs.statSync(path.join(w.dir,'talk',kept()[0])).size,0,'before the first piece');await power('lock-screen');await power('suspend');
    await until(()=>!w.mark(),'the microphone gone');const cut=probe(path.join(w.dir,'talk',kept()[0])),said=Number(cut.packets.at(-1).pts_time);assert.ok(said>.4,`${said} s`);fs.writeFileSync(path.join(w.dir,'keys'),''); /* else the key program that starts now says it all again */ await power('resume');await power('unlock-screen');await until(()=>w.mark(),'it listens again');
    assert.deepEqual([ahi.notes.length,kept().length],[8,1]);await w.page.evaluate(()=>window.dispatchEvent(new Event('focus')));const row=w.page.locator('#notes li');await row.waitFor();await row.locator('[id^=delete-]').click();await row.locator('[id^=delete-]').click();await until(()=>!kept().length,'deleted');step(`locked and asleep in the middle: ${said.toFixed(1)} s are there, kept and not sent`);
    await w.page.click('#switch');await w.page.waitForSelector('#switch[aria-checked=false]');await until(()=>!w.mark(),'its window gone');step('turned off: the window for the microphone is gone');
    ahi.listen=false;const m=await open('mac',{platform:'darwin',home:''});fs.writeFileSync(path.join(m.dir,'refused'),'');
    await m.page.click('#switch');await m.page.waitForSelector('#sign-in:not([hidden])');await m.shot('server-sign-in');
    await m.page.fill('#address',base);await m.page.fill('#code','GOOD-CODE');await m.page.click('#sign-in button');await until(async()=>/OpenAI or Cartesia/.test(await m.page.textContent('#rows')),'what is missing');await m.shot('missing');step('another AHI by address and code; what is missing is named');
    const h=await open('he',{lang:'he'});await h.page.waitForSelector('html[dir=rtl]');await h.page.click('#switch');await h.page.waitForSelector('#rows li');await h.shot('hebrew');await h.page.click('#look');await h.shot('hebrew-dark');assert.deepEqual(await h.page.evaluate('[59.4,59.6,125].map(length)'),['0:59','1:00','2:05']);step('Hebrew, light and dark');
    const linux=path.join(root,'linux');fs.mkdirSync(linux);const l=await launch(linux,{platform:'linux'});await until(()=>l.evaluate(()=>!!globalThis.talk),'the app');
    assert.deepEqual(await l.evaluate(async({systemPreferences})=>{const v=await globalThis.talk.look();return [typeof systemPreferences.getMediaAccessStatus,v.available,v.on,v.mic];}),['undefined',false,false,null]);step('Linux: not offered, and nothing is asked of the system');
    for(const x of [w,m,h])assert.ok(await x.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'nothing is cut off');
    console.log(`Pictures: ${out}`);
  }catch(e){for(const a of apps)console.error(await a.evaluate(()=>JSON.stringify(globalThis.talk.view())).catch(()=>'gone'));console.error(log);throw e;
  }finally{await Promise.all(apps.map(a=>a.close().catch(()=>{})));server.close();fs.rmSync(root,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
