/**
 * A preview believes it stands alone at "/", while it is served from a path of the gateway's. Its own addresses
 * are put right on the way through, and a small script does the same for the ones it makes up as it runs. Fenced
 * in, it has no storage of its own either, so it gets some that lasts as long as the page.
 */
const HTML = /(\s(?:src|href|action|formaction|poster|data-src)\s*=\s*["']?)\/(?!\/)/gi, SET = /(\ssrcset\s*=\s*["'])([^"']*)/gi, CSS = /(\burl\(\s*["']?|@import\s+["'])\/(?!\/)/g, JS = /(\bfrom\s*["']|\bimport\s*(?:\(\s*)?["'])\/(?!\/)/g;
export function rehome(text: string, mime: string, base: string): string {
  const to = `$1${base}/`;
  if (/html/.test(mime)) return text.replace(HTML, to).replace(SET, (_m, a: string, v: string) => a + v.replace(/(^|,\s*)\/(?!\/)/g, to)).replace(/\sintegrity\s*=\s*("[^"]*"|'[^']*')/gi, "").replace(CSS, to).replace(JS, to);
  return /css/.test(mime) ? text.replace(CSS, to) : text.replace(JS, to).replace(CSS, to);
}
export const home = (base: string): string => `(()=>{const B=${JSON.stringify(base)},O=location.origin==="null"?new URL(location.href).origin:location.origin;
const fix=u=>{let s=u instanceof URL?u.href:u;if(typeof s!=="string")return u;if(s.startsWith(O+"/"))s=s.slice(O.length);return s[0]==="/"&&s[1]!=="/"&&!s.startsWith(B+"/")?B+s:u};
const wrap=(o,k,i)=>{const f=o&&o[k];if(f)o[k]=function(...a){if(a.length>i&&a[i]!=null)a[i]=fix(a[i]);return f.apply(this,a)}};
const F=window.fetch;window.fetch=(u,o)=>F(u instanceof Request?new Request(fix(u.url),u):fix(u),o);
wrap(XMLHttpRequest.prototype,"open",1);wrap(History.prototype,"pushState",2);wrap(History.prototype,"replaceState",2);wrap(window,"open",0);
if(window.EventSource){const E=EventSource;window.EventSource=class extends E{constructor(u,o){super(fix(u),o)}}}
for(const[t,ks]of[["Script",["src"]],["Link",["href"]],["Image",["src"]],["Anchor",["href"]],["Form",["action"]],["Source",["src"]],["Media",["src"]],["IFrame",["src"]]]){const p=window["HTML"+t+"Element"].prototype;for(const k of ks){const d=Object.getOwnPropertyDescriptor(p,k);d&&d.set&&Object.defineProperty(p,k,{...d,set(v){d.set.call(this,fix(v))}})}}
const A=Element.prototype.setAttribute;Element.prototype.setAttribute=function(k,v){return A.call(this,k,/^(src|href|action|formaction|poster)$/i.test(k)?fix(v):v)};
new MutationObserver(l=>{for(const m of l)for(const n of m.addedNodes)if(n.nodeType===1)for(const e of[n,...n.querySelectorAll("[src],[href],[action]")])for(const k of["src","href","action"]){const v=e.getAttribute(k);if(v&&fix(v)!==v)A.call(e,k,fix(v))}}).observe(document,{childList:true,subtree:true});
const shelf=()=>{const m=new Map;return new Proxy({getItem:k=>m.has(k+"")?m.get(k+""):null,setItem:(k,v)=>void m.set(k+"",v+""),removeItem:k=>void m.delete(k+""),clear:()=>m.clear(),key:i=>[...m.keys()][i]??null},{get:(t,k)=>k==="length"?m.size:k in t?t[k]:typeof k==="string"&&m.has(k)?m.get(k):undefined,set:(t,k,v)=>(m.set(k+"",v+""),true),deleteProperty:(t,k)=>(m.delete(k),true),ownKeys:()=>[...m.keys()],getOwnPropertyDescriptor:(t,k)=>m.has(k)?{value:m.get(k),enumerable:true,configurable:true,writable:true}:undefined})};
for(const k of["localStorage","sessionStorage"])try{void window[k]}catch{Object.defineProperty(window,k,{value:shelf(),configurable:true})}
if("serviceWorker"in navigator)try{void navigator.serviceWorker}catch{Object.defineProperty(navigator,"serviceWorker",{value:{controller:null,ready:new Promise(()=>{}),register:async()=>{throw new Error("No service worker in a preview.")},getRegistration:async()=>undefined,getRegistrations:async()=>[],addEventListener(){},removeEventListener(){}},configurable:true})}
try{void document.cookie}catch{const c=new Map;Object.defineProperty(document,"cookie",{configurable:true,get:()=>[...c].map(([k,v])=>k+"="+v).join("; "),set:s=>{const[p]=String(s).split(";"),i=p.indexOf("=");if(i>0)/max-age=0|expires=thu, 01 jan 1970/i.test(s)?c.delete(p.slice(0,i).trim()):c.set(p.slice(0,i).trim(),p.slice(i+1).trim())}})}
})();`;
