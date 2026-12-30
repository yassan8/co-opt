import {useLayoutEffect,useMemo,useRef,useState} from 'react';
import {primaryPrescriptionRows} from '../../../data/optical-subsystems';
import {getRefractiveIndex} from '../../../raytracing/core/ray-paraxial';
import {resolvePhysicalRequest} from '../../analysis/surface-model.mjs';
import {useLabel,type Data} from '../../ui/components/SurfaceControls';
import {applyPhysicalSettings} from '../SurfaceSession';
import {openOptics} from '../physical/tools';
import {run,finite,type SurfaceData} from '../physical/model';
import Workspace,{type LightStudy} from './Workspace';
import {channel,ticket,linkPrefix,readHousing,readSnapshot} from './exchange';
import {complete,type Housing} from './model';

type LinkProps={source:SurfaceData;revision:string;study:LightStudy};
function Link({source,revision,study}:LinkProps){
  const t=useLabel();
  const [message,say]=useState(''),[pending,connect]=useState(false);
  const [receipt,received]=useState<{revision:string;draft:string}>();
  const session=useRef<(reason?:string)=>void>();
  const draft=JSON.stringify(study.h);
  const latest=useRef(study);
  useLayoutEffect(()=>{latest.current=study;});
  // A changed draft, switched file, locked design or unmounted MDI window
  // revokes the original transaction even when configuration IDs are reused.
  useLayoutEffect(()=>{
    const revoke=()=>session.current?.(t('連携を解除しました。開き直してください。','Link closed. Open co-light again.'));
    window.addEventListener('pagehide',revoke);
    return ()=>{window.removeEventListener('pagehide',revoke);revoke();};
  },[revision,draft]);
  if(!/^https?:$/.test(location.protocol)||'__TAURI_INTERNALS__' in window)return null;

  function open(){
    const {config}=source;
    try{
      if(!window.BroadcastChannel)throw Error(t('このブラウザーはタブ間の連携に対応していません。','This browser cannot link tabs.'));
      received(undefined);
      const request=resolvePhysicalRequest(source,{op:'lightTrace',coLight:complete(study.h)},getRefractiveIndex);
      finite(request);
      const snapshot=readSnapshot({kind:'co-light.study',version:1,configurationId:String(config.id??1),
        label:String(config.name??config.id??'co-opt'),request});
      const id=ticket(),port=channel(id),token=new AbortController();
      const url=new URL('/co-light/',location.origin);
      url.hash=linkPrefix+id;
      let phase:'waiting'|'sent'|'active'|'validating'='waiting';
      const timeout=()=>close(t('co-lightに接続できません。ポップアップと配信先を確認してください。','Cannot reach co-light. Check the site and pop-up permission.'));
      let timer=window.setTimeout(timeout,30000);
      function close(reason='',type='closed'){
        if(token.signal.aborted)return;
        clearTimeout(timer);
        token.abort();
        session.current=undefined;
        port.send(type);
        port.close();
        connect(false);
        say(reason);
      }
      session.current=close;
      async function receive(body:Data){
        try{
          if(body?.configurationId!==snapshot.configurationId)throw Error('Configuration mismatch');
          const h=readHousing(body.housing) as Housing;
          const validation=await run(source,{op:'lightTrace',coLight:h,validateOnly:true},token.signal);
          token.signal.throwIfAborted();
          if(validation.result.validated!==true)throw Error(t('機構を検証できませんでした。','Housing validation failed.'));
          if(latest.current.busy||latest.current.conflict||JSON.stringify(latest.current.h)!==draft){
            close(t('編集状態が変わりました。再度開いてください。','The draft changed. Reopen co-light.'));return;
          }
          close('','received');
          received({revision,draft:JSON.stringify(h)});
          latest.current.update(h);
          void latest.current.trace(h);
        }catch(e){if(!token.signal.aborted)close((e as Error).message,'rejected');}
      }
      port.listen((type,body)=>{
        if(type==='closed'){close(t('連携を終了しました。','Link closed.'));return;}
        if(type==='ready'&&phase==='waiting'){
          phase='sent';
          try{port.send('design',snapshot);}catch(e){close((e as Error).message);}
        }else if(type==='loaded'&&phase==='sent'){
          clearTimeout(timer);
          timer=window.setTimeout(()=>close(t('連携が期限切れです。再度開いてください。','Link expired. Open co-light again.')),2*60*60*1000);
          phase='active';
          say(t('co-lightで編集中','Editing in co-light'));
        }else if(type==='result'&&phase==='active'){
          phase='validating';
          say(t('機構を検証中…','Checking housing…'));
          void receive(body);
        }
      });
      connect(true);say(t('co-lightに接続中…','Connecting to co-light…'));
      window.open(url.href,'_blank','noopener,noreferrer');
    }catch(e){session.current?.();say((e as Error).message);}
  }
  const note=message||(receipt?.revision===revision&&receipt.draft===draft?
    study.dirty?t('鏡筒・遮光板を受信しました。比較後に［設計に適用］を押してください。','Housing received. Review and apply to design.'):
      t('機構の変更はありません。','The saved housing is unchanged.'):'');
  return <>
    {pending?<button onClick={()=>session.current?.()}>{t('連携を解除','Disconnect')}</button>:
      <button onClick={open} disabled={study.busy||!!study.conflict||!!source.config.metadata?.locked}
        title={t('使用中の構成を別のタブで開きます','Open the current configuration in a new tab')}>{t('co-lightで開く','Open in co-light')}</button>}
    {note&&<span role="status" className="cl-exchange">{note}</span>}
  </>;
}
export default function Embedded({config,rows,revision,title}:{config:Data;rows:Data[];revision:string;title:string}){
  const t=useLabel();
  const resolved=useMemo(()=>{
    try{return {source:{config,rows:primaryPrescriptionRows(config as Parameters<typeof primaryPrescriptionRows>[0])??rows} as SurfaceData};}
    catch(e){return {error:(e as Error).message};}
  },[revision]);
  const {source}=resolved;
  if(!source)return <p role="alert">{resolved.error}</p>;
  return <Workspace embedded source={source} revision={revision}
    actions={study=><><Link source={source} revision={revision} study={study}/>
      <button onClick={()=>openOptics('emitter')}>{t('光源配置','Emitter')}</button>
      <button onClick={()=>openOptics('sensor')}>{t('センサー','Sensor')}</button></>}
    save={coLight=>applyPhysicalSettings(config.id,revision,{version:1,...config.physicalOptics,coLight},null,title)}/>;
}
