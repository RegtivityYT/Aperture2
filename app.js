const $ = (s) => document.querySelector(s);
function storageGet(key, fallback='') { try { const value=localStorage.getItem(key); return value===null?fallback:value; } catch (_) { return fallback; } }
function storageSet(key,value) { try { localStorage.setItem(key,value); return true; } catch (_) { return false; } }
function makeId() { if(window.crypto&&typeof window.crypto.randomUUID==='function') return window.crypto.randomUUID(); return 'tab-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2); }
function rewriteJs(code,base,root){
  if(code.indexOf('import')<0&&code.indexOf('export')<0)return code;
  const px=(spec)=>{if(!/^(\.{0,2}\/|https?:\/\/)/i.test(spec))return null;try{const u=new URL(spec,base);return /^https?:$/.test(u.protocol)?root+encodeURIComponent(u.href):null}catch(_){return null}};
  code=code.replace(/(\b(?:import|export)\b[^'"`;()]*?\bfrom\s*|\bimport\s*)(["'])([^"'\\\n]+)\2/g,(m,pre,q,spec)=>{const p=px(spec);return p?pre+q+p+q:m});
  code=code.replace(/(^|[^.\w$])import\s*\(/g,(m,pre)=>pre+'__apI('+JSON.stringify(base)+',');
  code=code.replace(/\bimport\.meta\.url\b/g,JSON.stringify(base));
  return code;
}
let savedBookmarks=[]; try { const parsed=JSON.parse(storageGet('aperture-bookmarks','[]')); if(Array.isArray(parsed)) savedBookmarks=parsed; } catch (_) {}
const state = { tabs: [], active: null, bookmarks: savedBookmarks, worker: storageGet('aperture-worker', '') };
let frame = $('#page-frame');
let navigationSequence = 0;
let frameLoadTimer = null;
let renderedTabId = null;
let frameLoaded = false;
let hiddenAt = 0;
let resumeTimer = null;
// Scripts are enabled in the viewer (sandboxed, on the Worker origin), so keep inline handlers like onclick="..."; DOMPurify would strip them and break many sites.
try{ if(window.DOMPurify) DOMPurify.addHook('uponSanitizeAttribute',(node,data)=>{ if(/^on[a-z]+$/i.test(data.attrName)) data.forceKeepAttr=true; }); }catch(_){}
let viewerOrigin = '';
let isoReports = {};
let lastNav = [];
function renderIso(){const el=$('#iso-status');if(!el)return;const r=Object.values(isoReports).sort((a,b)=>a.depth-b.depth);el.textContent=r.length?'Isolation: '+r.map(x=>(x.depth<=1?'page':'frame '+(x.depth-1))+' '+(x.host||'?')+' '+(x.isolated&&x.sab?'✓':'✗')).join(' · '):'';const head=el.textContent;if(lastNav.length){el.title=head+' | '+lastNav.join(' | ');el.textContent=head+' | '+lastNav.slice(-3).join(' | ');}else el.title=head;}
if (!window.crossOriginIsolated) $('#isolation-warning')?.classList.remove('hidden');
function newTab(url='') { const tab={id:makeId(),url:'',title:'New tab',history:[],index:-1}; state.tabs.push(tab); state.active=tab.id; renderTabs(); if(url) navigate(url); else showStart(); }
function current(){return state.tabs.find(t=>t.id===state.active)}
function renderTabs(){ $('#tab-strip').innerHTML=''; state.tabs.forEach(t=>{const el=document.createElement('div');el.className='tab'+(t.id===state.active?' active':'');const label=document.createElement('span');label.textContent=t.title;label.title=t.title;label.onclick=()=>{state.active=t.id;renderTabs();t.url?displayCurrent():showStart()};const close=document.createElement('button');close.textContent='×';close.onclick=e=>{e.stopPropagation();state.tabs=state.tabs.filter(x=>x.id!==t.id);if(!state.tabs.length)newTab();else{if(state.active===t.id)state.active=state.tabs[state.tabs.length-1].id;renderTabs();current().url?displayCurrent():showStart()}};el.append(label,close);$('#tab-strip').append(el)}); }
function showStart(){ navigationSequence++; if(frameLoadTimer!==null){clearTimeout(frameLoadTimer);frameLoadTimer=null;} renderedTabId=null; frameLoaded=false; $('#start-page').classList.remove('hidden');frame.classList.add('hidden');$('#loading').classList.add('hidden');$('#error-panel').classList.add('hidden');$('#address').value='';$('#page-host').textContent='APERTURE VIEWER';$('#status-text').textContent='Ready when you are'; }
function normalize(input){let v=input.trim();if(!v)return '';if(!/^https?:\/\//i.test(v)){if(v.includes(' ')||!v.includes('.'))return 'https://www.google.com/search?q='+encodeURIComponent(v);v='https://'+v;}const u=new URL(v);if(!['http:','https:'].includes(u.protocol))throw new Error('Only http and https websites are supported.');return u.href;}
function showError(msg){navigationSequence++;renderedTabId=null;frameLoaded=false;if(frameLoadTimer!==null){clearTimeout(frameLoadTimer);frameLoadTimer=null;}frame.classList.add('hidden');$('#loading').classList.add('hidden');$('#start-page').classList.add('hidden');$('#error-panel').classList.remove('hidden');$('#error-message').textContent=msg;$('#status-text').textContent='Page unavailable';}
async function navigate(input,push=true){
  const sequence=++navigationSequence;
  let url;
  try{url=normalize(input)}catch(e){showError(e.message);return}
  if(!url)return;
  const t=current();
  if(!t){showError('No active tab. Open a new tab and try again.');return;}
  if(!state.worker){showError('Set up your Cloudflare Worker first, then use the gear button beside the address bar to connect it.');return;}
  if(frameLoadTimer!==null){clearTimeout(frameLoadTimer);frameLoadTimer=null;}
  if(push){t.history=t.history.slice(0,t.index+1);t.history.push(url);t.index++;}
  t.url=url;t.title=new URL(url).hostname;renderTabs();
  $('#address').value=url;$('#page-host').textContent=new URL(url).hostname.toUpperCase();
  $('#start-page').classList.add('hidden');$('#error-panel').classList.add('hidden');
  frame.classList.add('hidden');$('#loading').classList.remove('hidden');$('#status-text').textContent='Connecting…';
  const controller=new AbortController();
  const requestTimer=setTimeout(()=>controller.abort(),20000);
  try{
    const response=await fetch(state.worker.replace(/\/$/, '')+'/?url='+encodeURIComponent(url),{headers:{'Accept':'application/json'},signal:controller.signal,cache:'no-store'});
    const data=await response.json();
    if(sequence!==navigationSequence)return;
    if(!response.ok)throw new Error(data.error||'The proxy could not fetch this website.');
    if(data.type!=='html')throw new Error('This destination did not return an HTML page.');
    const base=data.finalUrl||url;
    if(!window.DOMPurify)throw new Error('The page sanitiser did not load. Refresh Aperture or check your connection; scripts are not enabled without sanitisation.');
    const safe=DOMPurify.sanitize(data.html,{WHOLE_DOCUMENT:true,ADD_TAGS:['base','script','link','iframe'],ADD_ATTR:['target','rel','srcset','crossorigin','integrity','allow','allowfullscreen','frameborder','scrolling','loading','name'],FORBID_TAGS:['object','embed','meta']});
    const proxyRoot=state.worker.replace(/\/$/,'')+'/?resource=';
    const parsed=new DOMParser().parseFromString(safe,'text/html');
    const proxied=(raw,baseUrl)=>{try{const u=new URL(raw,baseUrl||base);if(!['http:','https:'].includes(u.protocol))return raw;return proxyRoot+encodeURIComponent(u.href)}catch(_){return raw}};
    parsed.querySelectorAll('[src],[href],[poster],[action]').forEach(el=>{
      for(const attr of ['src','href','poster','action'])if(el.hasAttribute(attr)){
        const value=el.getAttribute(attr);if(!value||value[0]==='#'||/^(data:|blob:|javascript:)/i.test(value))continue;
        if(el.tagName==='A'&&attr==='href')continue;
        el.setAttribute(attr,proxied(value,base));
      }
      if(el.hasAttribute('srcset'))el.setAttribute('srcset',el.getAttribute('srcset').split(',').map(part=>{const bits=part.trim().split(/\s+/);bits[0]=proxied(bits[0],base);return bits.join(' ')}).join(', '));
    });
    const policy="default-src 'self' https: http: data: blob:; script-src 'self' https: http: data: blob: 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'; style-src 'self' https: http: data: blob: 'unsafe-inline'; img-src 'self' https: http: data: blob:; font-src 'self' https: http: data: blob:; media-src 'self' https: http: data: blob:; connect-src 'self' https: http: ws: wss: data: blob:; worker-src 'self' https: http: blob:; frame-src 'self' https: http: data: blob:; object-src 'none'; base-uri https: http:; form-action 'self' https: http:";
    const workerOrigin=new URL(state.worker).origin; viewerOrigin=workerOrigin; isoReports={}; lastNav.push('LOAD '+url.slice(0,120)); if(lastNav.length>150)lastNav.shift(); renderIso();
    const bridge=`<script src="${workerOrigin}/?bridge=1"></script>`;
    parsed.querySelectorAll('[integrity]').forEach(el=>el.removeAttribute('integrity'));
    parsed.querySelectorAll('script:not([src])').forEach(el=>{const ty=(el.getAttribute('type')||'').toLowerCase();if(ty&&!/(javascript|ecmascript|module)/.test(ty))return;el.textContent=rewriteJs(el.textContent,base,proxyRoot);});
    parsed.querySelectorAll('base').forEach(el=>el.remove());
    const head=parsed.head||parsed.documentElement.insertBefore(parsed.createElement('head'),parsed.documentElement.firstChild);
    head.insertAdjacentHTML('afterbegin',`<base href="${base.replace(/"/g,'%22')}"><meta http-equiv="Content-Security-Policy" content="${policy}">`+bridge);
    const doc='<!doctype html>'+parsed.documentElement.outerHTML;
    if(sequence!==navigationSequence)return;
    // Replace the browsing context for each navigation. This discards stale documents,
    // prevents late load events from an earlier request, and avoids reusing a crashed frame.
    const nextFrame=frame.cloneNode(false);
    const viewerName='aperture-viewer-'+sequence; nextFrame.name=viewerName; // must be set before the iframe is inserted or Chrome won't resolve the form target
    nextFrame.onload=()=>{
      if(sequence!==navigationSequence)return;
      frameLoaded=true;
      if(frameLoadTimer!==null){clearTimeout(frameLoadTimer);frameLoadTimer=null;}
      $('#status-text').textContent='Page loaded · JavaScript enabled';
    };
    nextFrame.onerror=()=>{if(sequence===navigationSequence)showError('The embedded page failed to load. Try again or open a different site.');};
    frame.replaceWith(nextFrame);frame=nextFrame;renderedTabId=t.id;frameLoaded=false;
    frame.classList.remove('hidden');
    $('#loading').classList.add('hidden');
    $('#status-text').textContent='Loading page…';
    frameLoadTimer=setTimeout(()=>{
      if(sequence!==navigationSequence)return;
      frameLoadTimer=null;
      if(frame.contentDocument && frame.contentDocument.readyState==='complete')$('#status-text').textContent='Page loaded · JavaScript enabled';
      else { frameLoaded=false; showError('This page did not finish rendering. ChromeOS may have suspended the embedded page; press Try again to reload it.'); }
    },25000);
    // Load the prepared page as a real HTTP document from the proxy origin.
    // This lets the response carry COEP headers; srcdoc cannot carry response headers.
    // Mirror the real page's path + query in the viewer URL so scripts reading location.pathname / location.search
    // (e.g. ?mode=story&cfg=1) see the values they expect. The Worker routes on the 'viewer' parameter only.
    let viewerPath='/?viewer=1';
    try{const ru=new URL(base);if(!/[?&](bridge|workershim)=/.test(ru.search))viewerPath=ru.pathname+(ru.search?ru.search+'&':'?')+'viewer=1'+ru.hash;}catch(_){}
    const viewerUrl=state.worker.replace(/\/$/,'')+viewerPath;
    const form=document.createElement('form');
    form.method='POST'; form.enctype='multipart/form-data'; form.action=viewerUrl; form.target=viewerName;
    form.style.display='none';
    const payload=document.createElement('textarea'); payload.name='html'; payload.value=doc; form.appendChild(payload);
    document.body.appendChild(form); form.submit(); setTimeout(()=>form.remove(),3000);
  }catch(e){
    if(sequence!==navigationSequence)return;
    const detail=e&&e.name==='AbortError'?'The request timed out after 20 seconds.':(e.message||'Unknown loading error.');
    showError(detail+' If this site requires sign-in cookies, advanced browser APIs or blocks proxy requests, it may not be viewable here.');
  }finally{clearTimeout(requestTimer);}
}
window.addEventListener('message',e=>{if(e.origin===viewerOrigin&&e.data&&e.data.type==='aperture:nav'){const label=(e.data.depth<=1?'page':'frame '+(e.data.depth-1))+' '+String(e.data.kind).slice(0,40)+' → '+String(e.data.to).slice(0,200);lastNav.push(label);if(lastNav.length>150)lastNav.shift();renderIso();return;}if(e.origin===viewerOrigin&&e.data&&e.data.type==='aperture:diag'){isoReports[e.data.depth+':'+e.data.host]={depth:+e.data.depth||0,host:String(e.data.host||'').slice(0,60),isolated:!!e.data.isolated,sab:!!e.data.sab};renderIso();return;}if(e.source!==frame.contentWindow||!e.data||e.data.type!=='aperture:navigate'||typeof e.data.url!=='string')return;lastNav.push('REQUEST '+e.data.url.slice(0,160));renderIso();try{const u=new URL(e.data.url);if(['http:','https:'].includes(u.protocol))navigate(u.href)}catch(_){}});function wireFrameLinks(){}
$('#address-form').addEventListener('submit',e=>{e.preventDefault();navigate($('#address').value)});$('#hero-form').addEventListener('submit',e=>{e.preventDefault();navigate($('#hero-address').value)});$('#new-tab').onclick=()=>newTab();$('#back').onclick=()=>{const t=current();if(t.index>0){t.index--;t.url=t.history[t.index];navigate(t.url,false)}};$('#forward').onclick=()=>{const t=current();if(t.index<t.history.length-1){t.index++;t.url=t.history[t.index];navigate(t.url,false)}};$('#reload').onclick=()=>{const t=current();if(t.url)navigate(t.url,false)};$('#retry').onclick=()=>{const t=current();if(t.url)navigate(t.url,false)};$('#bookmark').onclick=()=>{const t=current();if(!t.url)return; if(!state.bookmarks.includes(t.url))state.bookmarks.push(t.url);storageSet('aperture-bookmarks',JSON.stringify(state.bookmarks));$('#status-text').textContent='Bookmark saved';};document.querySelectorAll('[data-url]').forEach(b=>b.addEventListener('click',()=>{switchView('browser');navigate(b.dataset.url)}));
function switchView(view){document.querySelectorAll('.view').forEach(v=>v.classList.remove('active'));$('#'+view+'-view').classList.add('active');document.querySelectorAll('.side-link').forEach(b=>b.classList.toggle('active',b.dataset.view===view));$('#crumb-current').textContent=view.toUpperCase();if(view==='browser'&&current()?.url)displayCurrent()}
function displayCurrent(){const t=current();if(!t)return;if(t.url){if(renderedTabId!==t.id || !frameLoaded || !frame.isConnected){navigate(t.url,false);return;}$('#address').value=t.url;frame.classList.remove('hidden');$('#start-page').classList.add('hidden');$('#error-panel').classList.add('hidden');$('#loading').classList.add('hidden');}else showStart();}document.querySelectorAll('.side-link').forEach(b=>b.onclick=()=>switchView(b.dataset.view));document.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>switchView(b.dataset.go));$('#show-bookmarks').onclick=()=>{if(!state.bookmarks.length){alert('No bookmarks saved yet.');return;}const choice=prompt('Saved bookmarks:\n'+state.bookmarks.map((x,i)=>`${i+1}. ${x}`).join('\n')+'\n\nEnter a number to open:');const u=state.bookmarks[Number(choice)-1];if(u){switchView('browser');navigate(u)}};
// ChromeOS/Chromebook recovery: Chrome may discard an embedded browsing context
// while the tab is backgrounded to reclaim memory. Reload the active page when the
// Aperture tab becomes visible again after a meaningful background interval.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = Date.now();
    return;
  }
  if (resumeTimer !== null) clearTimeout(resumeTimer);
  const wasAwayLongEnough = hiddenAt && Date.now() - hiddenAt > 1500;
  hiddenAt = 0;
  if (wasAwayLongEnough && $('#browser-view')?.classList.contains('active') && current()?.url) {
    frameLoaded = false;
    resumeTimer = setTimeout(() => {
      resumeTimer = null;
      const tab = current();
      if (tab?.url && $('#browser-view')?.classList.contains('active')) navigate(tab.url, false);
    }, 250);
  }
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted && $('#browser-view')?.classList.contains('active') && current()?.url) {
    frameLoaded = false;
    navigate(current().url, false);
  }
});
window.addEventListener('online', () => {
  const tab = current();
  if (tab?.url && $('#browser-view')?.classList.contains('active') && !frameLoaded) navigate(tab.url, false);
});
// Utilities
$('#format-json').onclick=()=>{try{$('#json-output').textContent=JSON.stringify(JSON.parse($('#json-input').value),null,2)}catch(e){$('#json-output').textContent='Invalid JSON: '+e.message}};$('#colour').oninput=e=>{$('#colour-value').textContent=e.target.value.toUpperCase();$('#colour-preview').style.background=e.target.value};$('#copy-colour').onclick=async()=>{const value=$('#colour-value').textContent;try{if(navigator.clipboard&&navigator.clipboard.writeText)await navigator.clipboard.writeText(value);else throw new Error('Clipboard unavailable');$('#status-text').textContent='Colour copied';}catch(_){$('#status-text').textContent='Clipboard unavailable in this browser';}};$('#count-input').oninput=e=>{const s=e.target.value;$('#words').textContent=s.trim()?s.trim().split(/\s+/).length:0;$('#chars').textContent=s.length};$('#encode').onclick=()=>$('#encode-output').textContent=encodeURIComponent($('#encode-input').value);$('#decode').onclick=()=>{try{$('#encode-output').textContent=decodeURIComponent($('#encode-input').value)}catch(e){$('#encode-output').textContent='Invalid encoded text'}};
// Worker setup: prompt on Ctrl+Shift+, so the endpoint can be configured after deployment.
function configureWorker(){const v=prompt('Cloudflare Worker URL (for example https://aperture-proxy.yourname.workers.dev):',state.worker);if(v!==null){state.worker=v.trim().replace(/\/$/,'');storageSet('aperture-worker',state.worker);$('#status-text').textContent='Proxy settings saved';}} $('#settings').onclick=configureWorker;
$('#iso-status')?.addEventListener('click',async()=>{const t=$('#iso-status').title||$('#iso-status').textContent;try{await navigator.clipboard.writeText(t);$('#status-text').textContent='Diagnostics copied';}catch(_){$('#status-text').textContent='Copy failed: '+t.slice(0,80);}});
try { newTab(); }
catch (error) {
  const message = 'Aperture could not start: ' + (error && error.message ? error.message : String(error));
  const status = document.querySelector('#status-text');
  if (status) status.textContent = message;
  const start = document.querySelector('#start-page');
  if (start) {
    start.classList.remove('hidden');
    const notice = document.createElement('div');
    notice.className = 'notice';
    notice.textContent = message + ' Try updating ChromeOS/Chrome, then reload Aperture.';
    start.prepend(notice);
  }
  console.error(message, error);
}
