const $=id=>document.getElementById(id),{t,apply}=window.AHI_I18N;
let v=null,busy=false,sure=null;
const L=(key,params)=>t(v?.lang||'en',key,params);
const el=(tag,props={},...kids)=>{const e=Object.assign(document.createElement(tag),props);e.append(...kids);return e;};
const button=(text,run,kind='secondary',id)=>el('button',{type:'button',className:kind,textContent:text,onclick:run,...(id?{id}:{})});

/** Asks the app, then shows what is so now. One thing at a time. */
async function ask(what,arg){
  if(busy)return;busy=true;document.body.setAttribute('aria-busy','true');$('switch').disabled=true;
  if(what==='on')$('state').textContent=L('talk.turningOn');
  try{v=await window.talk.ask(what,arg);}catch{if(v)v.error='failed';}
  busy=false;document.body.removeAttribute('aria-busy');$('switch').disabled=false;show();
}
const row=(name,words,ok,...buttons)=>el('li',{},el('div',{},el('b',{textContent:name}),el('small',{textContent:words})),el('div',{className:'button-row'},...(ok===true?[el('span',{className:'tag verified',textContent:L('talk.ready')})]:ok===false?[el('span',{className:'tag short',textContent:L('talk.missing')})]:[]),...buttons));
function rows(){
  const a=v.account,out=[];
  out.push(a?row(L('talk.account'),v.agent?L('talk.account.ok',{agent:v.agent,name:a.name}):L('talk.account.as',{name:a.name}),true)
    :row(L('talk.account'),L('talk.account.none'),false,...(v.home?[button(L('talk.connect'),()=>ask('on'),'secondary','connect')]:[])));
  out.push(row(L('talk.mic'),L(v.mic==='granted'?'talk.mic.ok':'talk.mic.no'),v.mic==='granted',...(v.mic==='granted'?[]:[button(L(v.mic==='unknown'?'talk.allow':'talk.openSystem'),()=>ask('mic'),'secondary','mic')])));
  if(v.platform==='darwin')out.push(row(L('talk.keys'),L(v.keyAccess?'talk.keys.ok':'talk.keys.no'),v.keyAccess,...(v.keyAccess?[]:[button(L('talk.allow'),()=>ask('keys'),'secondary','keys-allow')])));
  out.push(row(L('talk.voice'),L(v.listen?'talk.voice.ok':v.listen===false?'talk.voice.no':'talk.voice.unknown'),v.listen,...(v.listen===false&&v.canOpenVoice?[button(L('talk.voice.open'),()=>ask('voice'),'secondary','voice')]:[])));
  return out;
}
const KNOWN=['cut','unknown','interrupted','long','signedOut','empty','disk'];
const length=s=>{s=Math.round(s);return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;};
function note(n){
  const why=!n.why?L('talk.why.waiting'):KNOWN.includes(n.why)?L(`talk.why.${n.why}`):L('talk.why.refused',{why:n.why});
  const when=new Date(n.saidAt).toLocaleString(v.lang,{dateStyle:'medium',timeStyle:'short'});
  return el('li',{},el('div',{},el('b',{textContent:n.seconds?L('talk.kept.one',{when,length:length(n.seconds)}):when}),el('small',{textContent:n.mine||n.why==='unknown'?why:L('talk.why.other')})),
    el('div',{className:'button-row'},...(n.why&&n.mine&&v.on&&!v.missing?[button(L('talk.send'),()=>ask('send',n.id),'secondary',`send-${n.id}`)]:[]),
      button(L(sure===n.id?'talk.deleteSure':'talk.delete'),()=>{if(sure===n.id){sure=null;ask('delete',n.id);}else{sure=n.id;show();}},'text',`delete-${n.id}`)));
}
function show(){
  if(!v)return;
  const focus=document.activeElement?.id,mac=v.platform==='darwin';
  apply(v.lang,document);document.title=L('talk.title');
  $('switch').setAttribute('aria-checked',String(v.on));
  $('state').textContent=!v.on?L('talk.off'):v.missing?L('talk.short'):L('talk.on',{key:L(`talk.key.${v.key}`)});
  $('error').hidden=!v.error;$('error').textContent=v.error?L(`talk.err.${v.error}`):'';
  $('needs').hidden=!v.on;$('rows').replaceChildren(...(v.on?rows():[]));
  $('sign-in').hidden=!v.on||!!v.account||v.home;
  $('choices').replaceChildren(...v.keys.map(k=>el('label',{},el('input',{type:'radio',name:'key',id:`key-${k}`,checked:k===v.key,onchange:()=>ask('key',k)}),L(`talk.key.${k}`))));
  $('key-note').textContent=L(mac?'talk.keyNote.mac':'talk.keyNote.win');
  $('kept').hidden=!v.kept.length;$('notes').replaceChildren(...v.kept.map(note));
  if(focus)document.getElementById(focus)?.focus();
}
$('switch').addEventListener('click',()=>ask(v.on?'off':'on'));
$('sign-in').addEventListener('submit',e=>{e.preventDefault();ask('sign-in',{address:$('address').value,code:$('code').value}).then(()=>{$('code').value='';});});
window.talk.changed(()=>ask('get'));
window.addEventListener('focus',()=>ask('look')); // back from the system's settings
ask('look');
