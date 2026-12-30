import {readFilmTransfer,type FilmTransfer} from '../../../data/coating-transfer';

export function directFilmAvailable(){
  return typeof BroadcastChannel!=='undefined' && !!window.crypto?.getRandomValues &&
    /^https?:$/.test(location.protocol) && !('__TAURI_INTERNALS__' in window);
}

// Same-origin and one-shot. The tab never gets access to the parent window,
// a design object, its path or a long-lived shared browser cache.
export function launchFilm(face:number,stack:FilmTransfer,language:string,ready:()=>void,
                            receive:(data:FilmTransfer)=>void,failed:(reason?:string)=>void,cancelled:()=>void){
  const token=Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
  const url=new URL('/co-film/',location.origin);
  url.searchParams.set('lang',language);
  url.searchParams.set('cofilm_analytics','off');
  url.hash='coopt-transfer='+token;
  const bus=new BroadcastChannel('co-opt-film/v1/'+token);
  let state:'waiting'|'sent'|'editing'|'closed'='waiting';
  const timeout=window.setTimeout(()=>{close();failed();},30000);
  function close(notify=true){
    if(state==='closed')return;
    clearTimeout(timeout);
    state='closed';
    if(notify)bus.postMessage({type:'closed'});
    bus.close();
    window.removeEventListener('pagehide',leave);
  }
  function leave(){close();}
  window.addEventListener('pagehide',leave);
  bus.onmessage=({data:m})=>{
    if(state==='closed')return;
    if(m?.type==='ready'&&state==='waiting'){
      state='sent';bus.postMessage({type:'stack',face,data:stack});
    }else if(m?.type==='loaded'&&state==='sent'){
      state='editing';clearTimeout(timeout);ready();
    }else if(m?.type==='result'&&state==='editing'){
      try{
        const data=readFilmTransfer(m.data);
        receive(data);
        bus.postMessage({type:'received'});
        close(false);
      }catch(e){bus.postMessage({type:'error',message:(e as Error).message});}
    }else if(m?.type==='closed'||m?.type==='error'){
      const dismissed=state==='editing'&&m.type==='closed';
      close(false);
      if(dismissed)cancelled();else failed(typeof m.message==='string'?m.message:undefined);
    }
  };
  try{window.open(url.href,'_blank','noopener,noreferrer');}
  catch(e){close();throw e;}
  return leave;
}
