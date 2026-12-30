/* The four sign-up screens. draw() turns what src/signup.cjs says into markup and nothing else; every step, check and
   word lives elsewhere (src/signup.cjs, ui/i18n.js). To restyle: change the markup in SCREENS and signup.css. What a
   control does is its data-do, with data-arg; keep those two and the ids of the fields. */
(function(root){
  const {t,apply,LANGS}=root.AHI_I18N,esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const btn=(text,act,arg='',kind='secondary',off=false)=>`<button type="button" class="${kind}" data-do="${act}" data-arg="${esc(arg)}" ${off?'disabled':''}>${esc(text)}</button>`;
  const head=(title,intro='')=>`<h1 tabindex="-1">${esc(title)}</h1>${intro?`<p class="intro">${esc(intro)}</p>`:''}`;
  const foot=next=>`<div class="su-foot">${next}</div>`;
  /** The way back to the eight steps, while there is nothing they would lose sight of. */
  const steps=(v,tr)=>v.server?.asked?'':`<p>${btn(tr('signup.steps'),'steps','','text small')}</p>`;
  /** Another place instead of this server, which stays as it is. */
  const leave=tr=>`<p>${btn(tr('signup.startOver'),'start-over')}</p><p class="su-small">${esc(tr('signup.startOverText'))}</p>`;
  const links=text=>[...new Set(text.match(/https:\/\/[^\s"'<>]+/g)||[])];
  const SCREENS={
    you:(v,tr)=>`${head(tr('signup.you.title'),tr('signup.you.intro'))}
      <label class="su-field">${esc(tr('signup.you.name'))}<input id="su-owner" maxlength="100" autocomplete="name" value="${esc(v.owner)}"></label>
      <div class="su-field"><span id="su-lang-label">${esc(tr('lang.label'))}</span><div class="su-langs" role="radiogroup" aria-labelledby="su-lang-label">${LANGS.map(l=>`<button type="button" role="radio" id="su-lang-${l}" lang="${l}" aria-checked="${v.language===l}" class="secondary" data-do="lang" data-arg="${l}">${esc(t(l,'lang.name'))}</button>`).join('')}</div></div>
      ${foot(btn(tr('signup.continue'),'you-next','','primary'))}${steps(v,tr)}`,
    where:(v,tr)=>{
      const w=v.where,s=v.server,onServer=w.chosen==='server'||v.wantServer,say=s&&s.say!=='choose'&&tr(`signup.say.${s.say}`,{detail:s.detail,name:s.name||''});
      const computer=`<section class="card su-place"><h2>${esc(tr('signup.where.computer'))} <span class="tag">${esc(tr('signup.where.computerTag'))}</span></h2><p>${esc(tr('signup.where.computerText'))}</p>
        <p class="su-small">${esc(tr('signup.you.folder',{folder:v.folder})).replace(esc(v.folder),`<bdi dir="ltr">${esc(v.folder)}</bdi>`)} ${v.folderReady?'':btn(tr('signup.you.change'),'folder','','text small')}</p>${btn(tr('signup.where.useComputer'),'here','',w.serverOffered?'secondary':'primary')}</section>`;
      if(!w.serverOffered&&!s?.asked)return head(tr('signup.where.title'),tr('signup.where.introOne'))+computer+steps(v,tr);
      if(!onServer&&!s?.asked)return head(tr('signup.where.title'),tr('signup.where.intro'))+`<section class="card su-place"><h2>${esc(tr('signup.where.server'))} <span class="tag">${esc(tr('signup.where.serverTag'))}</span></h2><p>${esc(tr('signup.where.serverText'))}</p>
        <p class="su-small">${esc(w.price?tr('signup.where.price',w.price):tr('signup.where.priceAsk'))}</p>${btn(tr('signup.where.useServer'),'want-server','','primary')}</section>`+computer+steps(v,tr);
      const words=say?`<p class="hint" role="status">${esc(say)}</p>`:'';
      if(s?.asked)return head(tr('signup.where.server'))+words+(['slow','no-name','no-cert','server-error','server-trouble','lost'].includes(s.say)?`<p>${btn(tr('signup.again'),'look')}</p>`:'')+(['paused','slow','no-name','no-cert','server-error','server-trouble','taken','not-yours','lost'].includes(s.say)&&!v.finished?leave(tr):'')+(s.say==='paused'?'':foot(btn(tr('signup.continue'),'go','ais','primary')));
      if(s?.choose?.length)return head(tr('signup.server.choose'),tr('signup.server.chooseText'))+words+s.choose.map(x=>`<section class="card su-row"><span><b dir="ltr">${esc(x.name)}</b><span class="su-small">${esc(tr('signup.server.spec',{plan:x.plan||'',cpus:x.cpus||'?',memory:x.memoryMb?Math.round(x.memoryMb/1024):'?'}))}</span>${x.memoryMb&&x.memoryMb<v.browserMb?`<span class="su-small">${esc(tr('signup.server.small'))}</span>`:''}</span>${btn(tr('signup.server.pick'),'choose',x.id,'primary')}</section>`).join('');
      return head(tr('signup.where.server'))+words+`<section class="card"><h2>${esc(tr('signup.server.buyTitle'))}</h2><p>${esc(tr('signup.server.buyText'))}</p><p>${btn(tr('signup.server.buy'),'page','buy')}</p>${w.affiliate?`<p class="su-small">${esc(tr('signup.where.affiliate'))}</p>`:''}${w.discount?`<p class="su-small">${esc(w.discount)}</p>`:''}<p class="su-small">${esc(tr('signup.where.priceAsk'))}</p></section>
        <section class="card"><h2>${esc(tr('signup.server.tokenTitle'))}</h2><p>${esc(tr('signup.server.tokenText'))}</p><p>${btn(tr('signup.server.tokens'),'page','tokens')}</p>
        <label class="su-field">${esc(tr('signup.server.token'))}<input id="su-token" type="password" autocomplete="off" spellcheck="false" dir="ltr"></label>${btn(tr('signup.server.use'),'token','','primary')} ${s?.hasToken?btn(tr('signup.again'),'look'):''}</section>`;
    },
    ais:(v,tr)=>{
      const s=v.server,waiting=v.where.chosen==='server'&&!s?.linked;
      const card=a=>{
        const step=a.step?`<p class="hint" role="status">${esc(tr(`signup.ai.${a.step}`))}</p>`:'';
        const own=a.prompt?`<p class="su-small">${esc(tr('signup.ai.own',{name:a.name}))}</p>${a.id==='codex'?`<p class="su-small">${esc(tr('signup.ai.codexSetting'))} ${btn(tr('signup.ai.codexGuide'),'page','codex','text small')}</p>`:''}
          ${links(a.prompt.text).map(u=>`<p>${btn(tr('signup.ai.link'),'link',u,'primary')}</p>`).join('')}
          <pre class="su-prompt" id="su-prompt" tabindex="0" dir="ltr" role="textbox" aria-multiline="true" aria-label="${esc(tr('signup.ai.screen',{name:a.name}))}" data-ai="${a.id}">${esc(a.prompt.text)}</pre>`:v.opened===a.id?`<p class="su-small">${esc(tr('signup.ai.ownWindow',{name:a.name}))}</p>`:'';
        const acts=a.on||!a.offered||a.step?'':a.prompt||v.opened===a.id?btn(tr('signup.ai.check'),'check',a.id,'primary')+(a.prompt?btn(tr('signup.cancel'),'stop-prompt',a.id,'text'):''):btn(tr('signup.ai.connect'),'connect',a.id,'secondary',waiting);
        return `<section class="card su-ai" data-ai-card="${a.id}"><h2>${esc(a.name)} ${a.on?`<span class="tag">${esc(tr('signup.ai.on'))}</span>`:a.offered?'':`<span class="tag">${esc(tr('signup.ai.later'))}</span>`}${a.main?` <span class="tag">${esc(tr('signup.ai.main'))}</span>`:''}</h2><p class="su-small">${esc(tr(`signup.ai.${a.id}`))}</p>${step}${own}<p>${acts}</p></section>`;
      };
      return head(tr('signup.ais.title'),tr('signup.ais.intro'))+(waiting&&s?`<p class="hint" role="status">${esc(s.say==='choose'?tr('signup.needPlace'):tr(`signup.say.${s.say}`,{detail:s.detail,name:s.name||''}))}</p>`:'')+(s?.say==='lost'&&!v.finished?`<p class="hint" role="status">${esc(tr('signup.say.lost',{name:s.name||''}))}</p><p>${btn(tr('signup.again'),'look')}</p>${leave(tr)}`:'')+v.ais.map(card).join('')+(v.busy?`<p class="hint" role="status">${esc(tr('signup.finishing'))}</p>`:'')+foot(v.finished?btn(tr('signup.continue'),'go','ready','primary'):btn(tr('signup.finish'),'finish','','primary',!v.canFinish||v.busy));
    },
    ready:(v,tr)=>{
      const server=v.where.chosen==='server',n=v.phone?.squares.length||0;
      const code=n?`<svg class="su-code" viewBox="-4 -4 ${n+8} ${n+8}" role="img" aria-label="${esc(tr('signup.ready.phoneText'))}"><rect x="-4" y="-4" width="${n+8}" height="${n+8}" fill="#fff"/><path fill="#000" d="${v.phone.squares.map((r,y)=>[...r].map((c,x)=>c==='1'?`M${x} ${y}h1v1h-1z`:'').join('')).join('')}"/></svg>`:'';
      return head(tr('signup.ready.title'),server?tr('signup.ready.server',{name:v.server.name}):tr('signup.ready.computer'))+`<p>${btn(tr('signup.ready.open'),'open','','primary')}</p>
        <section class="card"><h2>${esc(tr('signup.ready.phone'))}</h2>${server?`<p>${esc(tr('signup.ready.phoneText'))}</p>${code}<p>${btn(tr('signup.ready.phoneShow'),'phone')}</p>`:`<p>${esc(tr('signup.ready.phoneLater'))}</p>`}</section>
        ${server?`<p class="su-small">${esc(tr('signup.ready.browser'))}</p>`:''}${v.vaultKey?`<section class="card"><h2>${esc(tr('vault.title'))}</h2><p>${esc(tr(server?'vault.textServer':'vault.text'))}</p>${v.canSave?`<p>${btn(tr('vault.save'),'vault-copy')}</p>`:''}<p class="su-small" role="status">${esc(v.saved||'')}</p></section>`:''}${v.vaultKeyOwed?`<section class="card"><h2>${esc(tr('vault.title'))}</h2><p role="status">${esc(tr(v.vaultKey?'vault.notYet':'vault.failed'))}</p><p>${btn(tr('vault.again'),'vault-retry')}</p></section>`:''}
        ${server?`<section class="card"><p>${esc(tr('signup.ready.token'))}</p><p>${btn(tr('signup.ready.tokenOpen'),'page','tokens')}</p></section>`:''}<p class="su-small">${esc(tr('signup.ready.recovery'))}</p>`;
    },
  };
  /** Where the arrow in the top bar goes: the step before, or out of the server's own steps. Nowhere on the first and the last. */
  const back=v=>v.screen==='ais'?['go','where']:v.screen!=='where'?null:(v.where.chosen==='server'||v.wantServer)&&!v.server?.asked&&v.where.serverOffered?['not-server','']:['go','you'];
  const top=(v,tr)=>{
    const b=back(v),l=LANGS.find(x=>x!==v.language);
    return `<header class="su-top">${b?`<button type="button" class="text su-back" id="su-back" data-do="${b[0]}" data-arg="${b[1]}" aria-label="${esc(tr('signup.back'))}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 6-6 6 6 6"/></svg></button>`:'<span></span>'}<svg class="mark" role="img" aria-label="AHI"><use href="#ahi-mark"/></svg><button type="button" class="text" id="su-lang" lang="${l}" data-do="lang" data-arg="${l}">${esc(t(l,'lang.name'))}</button></header>`;
  };
  /** The page for this state, as text. */
  function draw(v){const tr=(k,p)=>t(v.language,k,p);const at=v.screens.indexOf(v.screen);return `${top(v,tr)}<ol class="su-steps">${v.screens.map((s,i)=>`<li class="${i<=at?'done':''}" ${i===at?'aria-current="step"':''}><span>${esc(tr(`signup.step.${s}`))}</span></li>`).join('')}</ol><p class="su-small su-count">${esc(tr('signup.stepNote',{n:at+1}))}</p><div class="su-page">${SCREENS[v.screen](v,tr)}<p class="su-error" id="su-error" role="alert"></p></div>`;}
  /** Keys as a terminal gets them. */
  const KEYS={Enter:'\r',Backspace:'\x7f',Escape:'\x1b',ArrowUp:'\x1b[A',ArrowDown:'\x1b[B',ArrowRight:'\x1b[C',ArrowLeft:'\x1b[D'};
  let again=null;
  /** out: what to show instead, once the owner chose the eight steps. */
  function start(invoke,place,out){
    if(again)return again();
    let v,mine={},shown='',timer,left=false,sent=Promise.resolve();
    const ask=(m,a)=>invoke(`signup:${m}`,a),$=s=>place.querySelector(s);
    const show=(next,focus)=>{
      if(next?.screens)v={...next,...mine};
      const html=draw(v);if(html===shown)return;
      const kept={},at=document.activeElement?.id,moved=shown&&!shown.includes(`data-screen="${v.screen}"`);
      for(const f of place.querySelectorAll('input'))kept[f.id]=f.value; // a redraw in the middle of typing loses nothing
      const first=!place.querySelector(`[data-screen="${v.screen}"]`);shown=html;place.innerHTML=`<div class="signup" data-screen="${v.screen}">${html}</div>`;
      if(!first)for(const f of place.querySelectorAll('input'))if(kept[f.id])f.value=kept[f.id];
      apply(v.language,document);document.title='AHI';
      if(first&&focus!==false&&moved)$('h1')?.focus();else if(at)document.getElementById(at)?.focus();
      const p=$('#su-prompt');if(p)p.scrollTop=p.scrollHeight;
    };
    const wrong=e=>{const x=$('#su-error');if(x)x.textContent=e?.message||'';};
    // What moves by itself: a server being made, a program that is talking. Slow when nothing is.
    const tick=()=>{clearTimeout(timer);timer=setTimeout(async()=>{
      const a=v.ais.find(x=>x.prompt?.running&&!x.step);
      try{if(a)show(await ask('prompt',a.id));else if((v.server?.asked&&!v.server.linked)||v.ais.some(x=>x.prompt))show(await ask('load'));}catch{/* the next look says */}
      if(!left)tick();
    },v.ais.some(x=>x.prompt?.running)?700:3000);};
    const does={
      lang:l=>ask('you',{owner:$('#su-owner')?.value,language:l}),
      'you-next':async()=>{await ask('you',{owner:$('#su-owner').value});return ask('go','where');},
      'want-server':()=>{mine.wantServer=true;return v;},'not-server':()=>{mine.wantServer=false;return {...v,where:{...v.where,chosen:v.where.chosen==='server'?null:v.where.chosen}};},
      folder:async()=>{const n=await ask('here',{change:true});return n.where.chosen?ask('go','ais'):n;},
      here:async()=>{await ask('here');return ask('go','ais');},
      token:()=>{const f=$('#su-token'),k=f.value;f.value='';return ask('token',k);},
      choose:id=>ask('choose',Number(id)),
      connect:async id=>{v.ais.find(a=>a.id===id).step='installing';show({...v});const n=await ask('connect',id);mine.opened=n.ais.find(a=>a.id===id).prompt?null:id;return n;},
      check:async id=>{v.ais.find(a=>a.id===id).step='checking';show({...v});const n=await ask('check',id);mine.opened=null;return n;},
      'vault-copy':async()=>{const n=await ask('vault-copy');mine.saved=n.saved&&n.message;return n;},
      steps:async()=>{const n=await invoke('steps');clearTimeout(timer);timer=null;left=true;shown='';mine={};document.body.classList.remove('su');out(n);},
      finish:async()=>{show({...v,busy:true});const n=await ask('finish');return n.where.chosen==='server'?ask('phone').catch(()=>n):n;},
    };
    let busy=false;
    place.addEventListener('click',async e=>{
      const el=e.target.closest('[data-do]');if(!el||busy)return;e.preventDefault();
      busy=true;el.disabled=true;wrong();
      try{const f=does[el.dataset.do];const n=await(f?f(el.dataset.arg):ask(el.dataset.do,el.dataset.arg));if(!left)show(n);}
      catch(err){try{show(await ask('load'));}catch{/* keep the words */}wrong(err);}
      finally{busy=false;el.disabled=false;if(el.id&&document.activeElement===document.body)document.getElementById(el.id)?.focus();}
    });
    place.addEventListener('keydown',e=>{
      if(e.target.id==='su-owner'&&e.key==='Enter')return $('[data-do="you-next"]').click();
      if(e.target.id==='su-token'&&e.key==='Enter')return $('[data-do="token"]').click();
      if(e.target.id!=='su-prompt'||e.metaKey||e.altKey||e.key==='Tab')return; // Tab leaves it, as everywhere
      const keys=e.ctrlKey?(e.key==='c'?'\x03':''):KEYS[e.key]||(e.key.length===1?e.key:'');
      if(!keys)return;e.preventDefault();type(e.target.dataset.ai,keys);
    });
    place.addEventListener('paste',e=>{if(e.target.id!=='su-prompt')return;e.preventDefault();type(e.target.dataset.ai,e.clipboardData.getData('text').trim());});
    const type=(id,keys)=>{sent=sent.then(()=>ask('type',{id,keys})).then(show,wrong);}; // in the order they were pressed
    again=()=>ask('load').then(n=>{left=false;document.body.classList.add('su');show(n,false);tick();});
    return again();
  }
  root.AHI_SIGNUP={draw,start};
  if(typeof module!=='undefined')module.exports=root.AHI_SIGNUP;
})(typeof window==='undefined'?globalThis:window);
