const $=id=>document.getElementById(id),{say,on}=window.stage;

// The mark
const show=({is,sound,long,words,aside,stop,rtl,lang})=>{
  document.documentElement.lang=lang;document.documentElement.dir=rtl?'rtl':'ltr';
  $('mark').dataset.is=is;$('mark').dataset.sound=sound;$('words').textContent=words;$('aside').textContent=aside;$('stop').setAttribute('aria-label',stop);
  $('words').toggleAttribute('data-long',long);
  if(is==='none')return;
  document.body.style.width=long?'544px':'max-content'; // measured free of the size the window has now
  const {width,height}=$('mark').getBoundingClientRect();document.body.style.width='';
  say({type:'size',width:width+24,height:height+24});
};
$('stop').addEventListener('click',()=>say({type:'stop'}));

// The microphone: open from mic-on to mic-off, and said to be closed only once it is.
let mic=null,turn=Promise.resolve();
const LONGEST=15*60e3+10e3; // the app ends it at 15 minutes; should it be gone, this does
function micOn(id){
  const m=mic={id,off:false,end:null};
  turn=turn.then(async()=>{
    let stream=null,seconds=null;
    try{
      if(m.off)return;
      stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
      if(m.off)return;
      const rec=new MediaRecorder(stream,{mimeType:'audio/webm;codecs=opus',audioBitsPerSecond:48000});
      let sent=Promise.resolve(),from=0;
      const over=new Promise(ok=>{rec.onstop=rec.onerror=ok;});
      rec.onstart=()=>{from=performance.now();};
      rec.ondataavailable=e=>{if(e.data.size)sent=sent.then(async()=>say({type:'sound',id,bytes:new Uint8Array(await e.data.arrayBuffer())}));};
      rec.start(1000);
      const timer=setTimeout(()=>m.end?.(),LONGEST);
      stream.getAudioTracks()[0].onended=()=>m.end?.(); // unplugged
      await new Promise(ok=>{m.end=ok;if(m.off)ok();});
      clearTimeout(timer);
      if(rec.state!=='inactive')rec.stop();
      await over;if(from)seconds=(performance.now()-from)/1000;
      stream.getTracks().forEach(t=>t.stop());stream=null;
      await sent;
    }catch{/* no microphone: nothing was recorded */}
    finally{stream?.getTracks().forEach(t=>t.stop());say({type:'mic-closed',id,seconds});}
  });
}
function micOff(id){if(mic?.id===id){mic.off=true;mic.end?.();}}

// The loudspeaker. An answer is a finished note, in one or more recordings, or sound that is still being made. This says the one
// word on it that the mark and Escape follow: sounding, or waiting (held, or nothing moves), until it says how it ended:
// end, enough (stopped after a moment of it counts: it was enough for whoever listened) or no. Heard is only what really came out.
let now=null;
const BEGUN=.2,EVERY=100,GAP=3000,STUCK=5000,QUIET=5*60e3; // seconds; the rest milliseconds. QUIET: talker.cjs has it too
/** at: seconds that came out; dry: all that is here was played and more is to come; over: played to its end. */
function recordings(note,failed){
  const urls=note.map(({bytes,mime})=>URL.createObjectURL(new Blob([bytes],{type:mime}))),el=new Audio();
  let i=0,before=0,held=true,over=false;
  const go=()=>{held=false;el.play().catch(()=>held||failed());};
  el.onended=()=>{before+=el.currentTime;if(++i<urls.length){el.src=urls[i];if(!held)go();}else over=true;};
  el.onerror=()=>failed();el.src=urls[0];
  return {at:()=>before+(over?0:el.currentTime),dry:()=>false,over:()=>over,go,hold(){held=true;el.pause();},close(){el.onended=el.onerror=null;el.pause();urls.forEach(u=>URL.revokeObjectURL(u));}};
}
function stream(rate){
  const ctx=new AudioContext({sampleRate:rate}),ahead=[];let next=0,done=0,whole=false,odd=new Uint8Array();
  const at=()=>{while(ahead[0]&&ctx.currentTime>=ahead[0].from+ahead[0].sec)done+=ahead.shift().sec;return done+(ahead[0]?Math.max(0,ctx.currentTime-ahead[0].from):0);};
  return {
    at,dry:()=>{at();return !whole&&!ahead.length;},
    over:()=>{at();return whole&&ctx.currentTime>=next+(ctx.outputLatency||0)+.1;}, // the last of it is still on its way out
    more(bytes){
      const all=new Uint8Array(odd.length+bytes.length);all.set(odd);all.set(bytes,odd.length);
      const n=all.length>>1;odd=all.slice(n*2);if(!n)return;
      const b=ctx.createBuffer(1,n,rate),to=b.getChannelData(0),from=new DataView(all.buffer);
      for(let i=0;i<n;i++)to[i]=from.getInt16(i*2,true)/32768;
      const node=ctx.createBufferSource();node.buffer=b;node.connect(ctx.destination);
      next=Math.max(next,ctx.currentTime+.03);node.start(next);ahead.push({from:next,sec:n/rate});next+=n/rate;
    },
    whole(){whole=true;},go:()=>void ctx.resume(),hold:()=>void ctx.suspend(),close:()=>void ctx.close()
  };
}
function play({n,note,rate,paused}){
  now?.end('no');
  const p=now={n,paused,is:'waiting',end(how){if(now!==p)return;now=null;clearInterval(p.watch);p.sound?.close();say({type:'played',n,how});}};
  const is=v=>{if(p.is!==v)say({type:'sounds',n,is:p.is=v});};
  let at=0,movedAt,wetAt,stillAt;
  p.fresh=()=>{movedAt=wetAt=stillAt=performance.now();};p.fresh();
  p.hold=on=>{p.paused=on;if(on){p.sound.hold();is('waiting');}else{p.fresh();p.sound.go();}};
  try{p.sound=note?recordings(note,()=>p.end('no')):stream(rate);p.hold(paused);}catch{return p.end('no');}
  p.watch=setInterval(()=>{
    if(p.paused)return;
    const t=performance.now(),got=p.sound.at(),dry=p.sound.dry();
    if(p.sound.over())return p.end('end');
    if(got>at){at=got;movedAt=wetAt=stillAt=t;is('sounding');}
    else if(t-movedAt>=GAP)is('waiting');
    if(!dry)wetAt=t;else{stillAt=t;if(t-wetAt>=QUIET){wetAt=t;say({type:'dry',n});}}
    if(t-stillAt>=STUCK)p.end('no'); // its output went away without a word
  },EVERY);
}
on(m=>{
  const p=now?.n===m.n?now:null;
  if(m.type==='mark')show(m);
  else if(m.type==='mic-on')micOn(m.id);
  else if(m.type==='mic-off')micOff(m.id);
  else if(m.type==='play')play(m);
  else if(m.type==='more')p?.sound.more(m.bytes);
  else if(m.type==='whole')p?.sound.whole();
  else if(m.type==='pause')now?.hold(true);
  else if(m.type==='resume')now?.paused&&now.hold(false);
  else if(m.type==='stop')now?.end(now.sound.at()>=BEGUN?'enough':'no');
});
