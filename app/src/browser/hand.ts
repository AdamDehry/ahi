/**
 * The hand an agent has on a build's preview: a small script that goes into the page as it passes through the
 * gateway. It answers only the app around it, lists what can be pressed, and presses it when told.
 */
export interface Control { n: number; what: string; label: string; value?: string; /** A plain link to another page of the preview, and `to`: which. */ link?: boolean; to?: string; sends?: boolean; /** A password, a code or a card number is typed here: nothing the page says about it leaves the page. */ secret?: boolean; off?: boolean }
export interface Seen { title: string; at: string; text: string; controls: Control[] }

export const HAND = `(()=>{if(parent===window)return;let list=[];
const Q="a[href],button,input:not([type=hidden]),textarea,select,[role=button],[role=link],[role=tab],[role=checkbox],[role=switch],[role=menuitem],[role=option],[onclick],summary";
const seen=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>2&&r.height>2&&s.visibility!=="hidden"&&s.opacity!=="0"};
const clean=s=>String(s||"").replace(/\\s+/g," ").trim().slice(0,100);
const name=e=>clean(e.getAttribute("aria-label")||(e.labels&&e.labels[0]&&e.labels[0].innerText)||(/^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName)?e.placeholder||e.name:e.innerText)||e.title||(/^(submit|button|reset)$/.test(e.type)?e.value:"")||"");
const field=e=>/^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName);
const secret=e=>field(e)&&(e.type==="password"||/cc-|one-time/.test(e.autocomplete||"")||/card.?(num|no)|cvv|cvc|passw|pin\\b|secret|token|api.?key|ssn|social.?sec|routing|account.?(num|no)|one.?time|\\botp\\b/i.test((e.name||"")+" "+(e.id||"")+" "+(e.placeholder||"")+" "+(e.getAttribute("aria-label")||"")+" "+((e.labels&&e.labels[0]&&e.labels[0].innerText)||"")));
const called=e=>secret(e)?"password field":name(e);
const words=()=>{let t=document.body.innerText||"";for(const e of document.querySelectorAll("input,textarea,select"))if(secret(e))for(const l of [...(e.labels||[]),...(e.getAttribute("aria-labelledby")||"").split(/\\s+/).map(i=>i&&document.getElementById(i))]){const s=l&&(l.innerText||"").trim();if(s&&s.length>3)t=t.split(s).join("password field")}return t.slice(0,12000)};
const to=e=>(e.pathname.slice(base.length)||"/")+e.search+e.hash;
const sends=e=>{const f=e.form||e.closest("form"),t=(e.type||"").toLowerCase();return !!f&&(f.method||"get").toLowerCase()!=="get"&&(t==="submit"||t==="image"||(e.tagName==="BUTTON"&&!t))};
const base=(/^\\/app\\/preview\\/[^/]+/.exec(location.pathname)||[""])[0];
const goes=e=>{const h=e.tagName==="A"?e.getAttribute("href")||"":"";return !!h&&h[0]!=="#"&&!e.target&&!e.hasAttribute("download")&&e.protocol===location.protocol&&!e.username&&!e.password&&e.host===location.host&&(e.pathname+"/").startsWith(base+"/")&&(e.pathname+e.search!==location.pathname+location.search)};
const look=()=>{list=[...document.querySelectorAll(Q)].filter(seen).slice(0,150);return{title:document.title,at:location.pathname.replace(/^\\/app\\/preview\\/[^/]+/,"")+location.search+location.hash,text:words(),controls:list.map((e,i)=>({n:i+1,what:e.tagName==="A"?"link":e.tagName==="INPUT"?(e.type||"text")+" field":e.tagName==="TEXTAREA"?"text field":e.tagName==="SELECT"?"list":e.getAttribute("role")||"button",label:called(e),...(/^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName)?{value:secret(e)?"":clean(e.type==="checkbox"||e.type==="radio"?(e.checked?"on":"off"):e.value)}:{}),...(goes(e)?{link:true,to:to(e)}:{}),...(sends(e)?{sends:true}:{}),...(secret(e)?{secret:true}:{}),...(e.disabled?{off:true}:{})}))}};
const it=(n,was)=>{const e=list[n-1];if(!e||!e.isConnected||(was!=null&&called(e)!==was))throw new Error("It is not on the page any more. Look again.");return e};
/* What was looked at is what is pressed: a link that leads elsewhere by now, or a button that sends by now, is another thing. */
const same=(e,d)=>{const l=goes(e)?to(e):null;if(l!==(d.to==null?null:d.to)||!!sends(e)!==!!d.sends)throw new Error("It leads somewhere else than when it was looked at. Look again.")};
const at=e=>{const r=e.getBoundingClientRect();return{x:Math.round(r.left+Math.min(r.width/2,r.width-4)),y:Math.round(r.top+r.height/2)}};
/* A choice of a list is the one that reads so, in all its letters; what it holds behind that picks nothing, and of two that read the same neither (browser/risk.ts, choiceOf). */
const flat=s=>String(s||"").replace(/\\s+/g," ").trim();
const choice=(e,v)=>{const all=[...e.options].filter(o=>[o,o.parentElement].every(x=>!x.disabled&&getComputedStyle(x).display!=="none")),as=f=>all.filter(o=>f(flat(o.label))===f(flat(v))),same=as(s=>s),is=same.length?same:as(s=>s.toLowerCase());if(is.length>1)throw new Error("Two of its choices read the same, so nothing was picked. Let them pick it.");if(!is.length)throw new Error("That is not one of its choices: "+all.map(o=>clean(o.label)).join(", ").slice(0,300));return is[0].index};
const set=(e,v)=>{const p=e.tagName==="SELECT"?HTMLSelectElement:e.tagName==="TEXTAREA"?HTMLTextAreaElement:HTMLInputElement,l=e.tagName==="SELECT";Object.getOwnPropertyDescriptor(p.prototype,l?"selectedIndex":"value").set.call(e,l?choice(e,v):v);e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}))};
const DO={look,point:d=>{const e=it(d.n);e.scrollIntoView({block:"center",behavior:"instant"});return at(e)},follow:d=>{const e=it(d.n,d.label);same(e,d);location.assign(e.href);return{}},click:d=>{const e=it(d.n,d.label);same(e,d);e.focus&&e.focus();e.click();return{}},type:d=>{const e=it(d.n);if(secret(e))throw new Error("Passwords and card numbers are typed by hand only.");e.focus();set(e,d.text);return{}},enter:d=>{const e=it(d.n);for(const t of["keydown","keypress","keyup"])e.dispatchEvent(new KeyboardEvent(t,{key:"Enter",code:"Enter",keyCode:13,bubbles:true,cancelable:true}));if(e.form)e.form.requestSubmit?e.form.requestSubmit():e.form.submit();return{}},scroll:d=>{(document.scrollingElement||document.body).scrollBy({top:d.by*innerHeight*.8,behavior:"smooth"});return{}}};
addEventListener("message",async e=>{if(e.source!==parent||!e.data||e.data.ahi!=="do")return;let r;try{r={ok:true,v:DO[e.data.do](e.data)}}catch(x){r={ok:false,why:String(x.message||x)}}parent.postMessage({ahi:"did",id:e.data.id,...r},"*")});
addEventListener("load",()=>parent.postMessage({ahi:"here",title:document.title},"*"));
})()`;
