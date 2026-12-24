import { invoke } from '@tauri-apps/api/core';
import type { Choice, Host, State, Relay, Owner, Preference } from '../shared/usage-channel';
import { isTauriRuntime } from './runtime';
import { validIdentity, validPacket, type Identity, type UsagePacket } from '../shared/usage-schema';

const origin = 'https://yassan8.github.io';
export const relayUrl = origin + '/co-opt/usage/v1.html';
// Do not put the remote frame in the workspace's document-wide iframe lists:
// some old layout publishers still enumerate them when a lens is edited.
function connect(identity:Identity):Relay {
  const holder=document.createElement('div');
  // Give the empty relay a non-scrollable host outside the visible UI.
  // A zero-size, display:none page may generate a spurious GA scroll.
  holder.setAttribute('aria-hidden','true');
  holder.style.cssText='position:fixed;top:0;left:0;visibility:hidden;pointer-events:none;width:1px;height:1px;overflow:hidden';
  const frame=document.createElement('iframe');
  frame.title='co-opt Desktop analytics';
  frame.width='1';
  frame.height='1';
  frame.tabIndex=-1;
  frame.referrerPolicy='no-referrer';
  // Always cross-origin. No popup, navigation, form, camera or file access.
  frame.sandbox.add('allow-scripts','allow-same-origin');
  frame.src=relayUrl;
  const channel=new MessageChannel();
  const port=channel.port1;
  let active=true, bound=false, ready=false;
  let pending:UsagePacket[]=[];
  const ignore=(event:MessageEvent)=>{
    if(event.source===frame.contentWindow) event.stopImmediatePropagation();
  };
  const dispose=()=>{
    active=false;
    pending=[];
    clearTimeout(timeout);
    window.removeEventListener('message',ignore,true);
    port.close();
    holder.remove();
  };
  const timeout=window.setTimeout(dispose,12000);
  port.onmessage=({data})=>{
    if(data==='closed') return dispose();
    if(!active || data!=='ready' || ready) return;
    clearTimeout(timeout);
    ready=true;
    for(const packet of pending) port.postMessage(packet);
    pending=[];
  };
  window.addEventListener('message',ignore,true);
  frame.onload=()=>{
    if(!active || bound || !frame.contentWindow) return;
    bound=true;
    const {clientId,os,version}=identity;
    frame.contentWindow.postMessage({clientId,os,version},origin,[channel.port2]);
  };
  frame.onerror=dispose;
  holder.attachShadow({mode:'closed'}).appendChild(frame);
  document.body.appendChild(holder);
  return {
    send(packet){
      if(!active || !validPacket(packet)) return;
      // Construct a fresh tuple, even if input carried extra properties.
      const clean:UsagePacket=[packet[0],packet[1],packet[2],packet[3],packet[4]];
      if(ready) port.postMessage(clean);
      else if(pending.length<16) pending.push(clean);
    },
    close(){
      if(!active) return;
      active=false;
      pending=[];
      if(!bound) return dispose();
      port.postMessage('stop');
      window.setTimeout(dispose,300);
    },
  };
}

export function installUsageHost() {
  const w=window as Owner;
  if (import.meta.env.MODE!=='desktop' || !isTauriRuntime() || w.self!==w.top ||
      w.__cooptUsageHost || navigator.webdriver || /\bCodex\b/i.test(navigator.userAgent) ||
      !['http://tauri.localhost','https://tauri.localhost','tauri://localhost'].includes(location.protocol+'//'+location.host) ||
      new URLSearchParams(location.search).get('coopt_analytics')==='off' ||
      Array.from(new URLSearchParams(location.search).keys()).some(k=>/^coopt_.*_window$/.test(k))) return;
  let state:State={choice:'unavailable',busy:true,failed:false};
  const subs = new Set<()=>void>();
  let current:Relay|undefined;
  let live=true;
  let revision=0;
  function change(choice:Choice,busy=false,failed=false) {
    state={choice,busy,failed};
    for(const fn of subs) fn();
  }
  function stop() { const old=current; current=undefined; old?.close(); }
  async function sync(allow?:boolean) {
    if(!live || (allow!==undefined && state.busy)) return;
    const generation=++revision;
    stop();
    change(state.choice,true);
    try {
      const pref=await invoke<Preference|null>('desktop_usage_preference',{allow:allow??null});
      if(!live || generation!==revision) return;
      if(!pref) return change('unavailable');
      if(allow!==undefined && pref.choice!==(allow?'granted':'declined')) throw Error();
      if(pref.choice==='granted' && validIdentity(pref)){
        change('granted');
        if(navigator.onLine!==false) {
          try { current=connect(pref); } catch { /* Never block the workspace. */ }
        }
      } else change(pref.choice==='declined'?'declined':'ask');
    } catch { if(live && generation===revision) change('declined',false,true); }
  }
  // A second instance sharing this WebView profile can only stop collection.
  // A storage entry is never sufficient evidence of consent.
  const withdrawn='coopt.usage.stop';
  const onStorage=(e:StorageEvent)=>{
    if(e.key===withdrawn) { ++revision; stop(); change('declined'); }
  };
  const host:Host={
    state:()=>state,
    listen(fn){ subs.add(fn); return ()=>{subs.delete(fn);}; },
    decide(allow){
      if(typeof allow!=='boolean' || state.busy) return;
      if(!allow) {
        try { localStorage.setItem(withdrawn,String(Date.now())); } catch { /* Only a cross-window notification. */ }
      }
      void sync(allow);
    },
    capture(){
      const session=current;
      if(!session) return;
      // A run that started before consent or spans a revocation is never sent.
      return packet=>{if(live && current===session && navigator.onLine!==false) session.send(packet);};
    }
  };
  w.__cooptUsageHost=host;
  window.addEventListener('storage',onStorage);
  const end=()=>{live=false;stop();delete w.__cooptUsageHost;subs.clear();window.removeEventListener('storage',onStorage);};
  window.addEventListener('pagehide',end,{once:true});
  void sync();
  return ()=>{window.removeEventListener('pagehide',end);end();};
}
