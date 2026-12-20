import {useEffect,useRef,useState} from 'react';
import {getActiveConfiguration} from '../../../data/table-configuration';
import {displaySurfaceNumber,surfaceIdentity,type RowSubsystem} from '../../../data/optical-subsystems';
import {readDigitEntry,auditDigitGroup,auditPrescriptionDigits,type DigitRef,type DigitReport} from '../../../data/digit-audit';
import {useAcceptedLensConfiguration} from '../../app/optimizer-lens-preview';
import {getUiLanguage,uiText as t} from '../../shared/ui-language';
import './digit-audit.css';

const keyOf=({row,field}:DigitRef)=>row+'/'+field;
const labels=()=>getUiLanguage()==='ja'?{
  auto:'レンズごと',manual:'行を指定',noise:'微小差を許容',accepted:'採択値',exit:'選択解除',
  lens:'レンズ',stop:'絞り',dummy:'ダミー',unpaired:'未分類',selection:'指定行',pass:'適合',fail:'不適合',
  invalid:'値を確認',nonPlanar:'平面以外',status:'判定',digits:'使用数字',duplicates:'重複',missing:'不足',
  front:'前面 R',back:'後面 R',ct:'中心厚',gap:'後続間隔',next:'面間隔',radius:'曲率半径',surface:'面',comment:'コメント',
  noRows:'検査する面がありません。',choose:'照合する半径と間隔を選択してください。',adjusted:'補正あり',
  hint:'各組で 0～9 を各1回。面番号を押すと、その組の対象を変更できます。',
  details:'数え方',rule:'符号と小数点を除き、0.5 は 05、2.40 は 24、105 は 105、平面は 0。絞り・最終ダミーは平面と直後の間隔で1組です。',
  precision:'微小差を許容すると、末尾に 0 や 9 が連続する場合に限り、差が 10⁻⁷ mm 以下の補正を表示します。設計値や最適化には影響しません。',
  verify:'数字だけを照合します。光学性能やレンズ構成の適否は別に確認してください。'
}:{
  auto:'By lens',manual:'Select rows',noise:'Allow small errors',accepted:'Accepted values',exit:'Clear selection',
  lens:'Lens',stop:'Stop',dummy:'Dummy',unpaired:'Unpaired',selection:'Selection',pass:'Pass',fail:'Fail',
  invalid:'Check data',nonPlanar:'Not flat',status:'Result',digits:'Digits',duplicates:'Repeated',missing:'Missing',
  front:'Front R',back:'Back R',ct:'Thickness',gap:'Next gap',next:'Spacing',radius:'Radius',surface:'Surface',comment:'Comment',
  noRows:'No surfaces to check.',choose:'Choose radii and spacings to check.',adjusted:'adjusted',
  hint:'Use each digit 0–9 once per group. Select surface numbers to change the group.',
  details:'Counting rules',rule:'Ignore the sign and decimal point. Count 0.5 as 05, 2.40 as 24, 105 as 105 and a plane as 0. Pair a flat stop or last dummy with its following gap.',
  precision:'The option only accepts corrections up to 10⁻⁷ mm where the decimal ends in a run of zeros or nines. It leaves the design and optimization unchanged.',
  verify:'This only checks digits. Verify optical performance and layout separately.'
};

function AuditTable({group}:{group:RowSubsystem}) {
  const [refs,setRefs]=useState<DigitRef[]|null>(null);
  const [noise,setNoise]=useState(false);
  const text=labels();
  const rows=group.rows;
  const report=auditPrescriptionDigits(rows,undefined,noise);
  const selected=refs && auditDigitGroup(rows,{kind:'selection',refs},noise);
  const surface=(i:number)=>'S'+displaySurfaceNumber(group,i);
  function verdict(r:DigitReport){
    return r.invalid?text.invalid:r.nonPlanar?text.nonPlanar:r.kind==='unpaired'?text.unpaired:r.pass?text.pass:text.fail;
  }
  function toggle(ref:DigitRef,checked:boolean){
    setRefs(prev=>checked?[...(prev??[]),ref]:(prev??[]).filter(r=>keyOf(r)!==keyOf(ref)));
  }
  const scroll=useRef<HTMLDivElement>(null);
  const manual=refs!==null;
  useEffect(()=>{
    const grid=scroll.current;
    if (!grid) return;
    const current=grid.querySelector<HTMLElement>('input:checked');
    grid.scrollTop=current?Math.max(0,current.offsetTop-grid.clientHeight/2):0;
    grid.scrollLeft=0;
  },[manual]);
  const numbered=(digits:string)=>[...digits].join(', ')||'—';
  const options=[text.auto,text.manual];
  const list=selected?[selected]:report.results;
  return <>
    <div className="digit-controls">
      <select aria-label={t('Digit check')} value={refs?'1':'0'} onChange={e=>setRefs(e.target.value==='0'?null:[])}>
        {options.map((option,i)=><option key={i} value={i}>{option}</option>)}
      </select>
      {refs && <button type="button" onClick={()=>setRefs([])} disabled={!refs.length}>{text.exit}</button>}
      <label><input type="checkbox" checked={noise} onChange={e=>setNoise(e.target.checked)}/>{text.noise}</label>
      {!selected && report.results.length>0 && <output data-audit-summary="" data-error={!report.pass}>
        {text.pass} {report.passed} / {report.results.length}
        {report.adjusted>0 && ' · '+text.adjusted+' '+report.adjusted}
      </output>}
    </div>
    {selected && <div className="digit-selected" role="status">
      {!refs?.length?text.choose:<>
        <strong data-error={!selected.pass}>{verdict(selected)}</strong>
        <span>{text.digits} <b>{selected.digits||'—'}</b></span>
        <span>{text.duplicates} {numbered(selected.duplicates)}</span>
        <span>{text.missing} {numbered(selected.missing)}</span>
      </>}
    </div>}
    <div className="digit-scroll" ref={scroll}>
      {!selected && (report.results.length?<table aria-label={text.auto}>
        <thead><tr>{[text.surface,text.status,text.digits,text.duplicates,text.missing,text.front,text.back,text.ct,text.gap].map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{report.results.map((r,i)=>{
          const lens=r.kind==='lens',values=lens?r.entries:[r.entries[0],null,null,r.entries[1]];
          return <tr key={i} data-audit={r.kind} data-error={!r.pass}>
            <th scope="row"><button type="button" onClick={()=>setRefs(r.refs)}>
              {r.kind!=='lens' && text[r.kind]+' '}{surface(r.refs[0].row)}{lens?'–'+surface(r.refs[1].row):''}
            </button></th>
            <td>{verdict(r)}{r.adjusted?' *':''}</td>
            <td className="digit-sequence">{r.digits||'—'}</td>
            <td>{numbered(r.duplicates)}</td><td>{numbered(r.missing)}</td>
            {values.map((e,j)=><td key={j}>{e?e.raw||'?':'—'}{e?.adjusted?' → '+(e.raw.startsWith('-')?'−':'')+e.text:''}</td>)}
          </tr>;
        })}</tbody>
      </table>:<p>{text.noRows}</p>)}
      {selected && <table aria-label={text.manual}>
        <thead><tr><th>{text.surface}</th><th>{text.radius} (mm)</th><th>{text.next} (mm)</th><th>{text.comment}</th></tr></thead>
        <tbody>{rows.slice(1,-1).map((row,j)=>{
          const i=j+1;
          return <tr key={i}><th scope="row">{surface(i)}</th>{(['radius','thickness'] as const).map(field=>{
            const ref={row:i,field},name=surface(i)+' '+(field==='radius'?text.radius:text.next);
            const part=readDigitEntry(rows,ref,noise);
            return <td key={field}><label><input type="checkbox" aria-label={name}
              checked={refs?.some(x=>keyOf(x)===keyOf(ref))??false} onChange={e=>toggle(ref,e.target.checked)}/>
              {part.raw||'?'}</label></td>;
          })}<td>{String(row.comment??'')}</td></tr>;
        })}</tbody>
      </table>}
      {selected && list.some(r=>r.adjusted) && <p>* {text.adjusted}　{list.flatMap(r=>r.entries.filter(e=>e.adjusted)
        .map(e=>surface(e.row)+(e.field==='radius'?' R':' T')+'　'+e.raw+' → '+(e.raw.startsWith('-')?'−':'')+e.text)).join('　/　')}</p>}
    </div>
    <details className="digit-notes">
      <summary>{text.details}{!selected && <span>{text.hint}</span>}</summary>
      <p>{text.rule}</p><p>{text.precision}</p><p>{text.verify}</p>
    </details>
  </>;
}

export function DigitAudit({back,phone}:{back:()=>void;phone:boolean}){
  const [config,setConfig]=useState(getActiveConfiguration);
  const [groupId,setGroupId]=useState('');
  const [session,nextSession]=useState(0);
  useEffect(()=>{
    const sync=()=>setConfig(getActiveConfiguration());
    const reset=()=>{sync();nextSession(s=>s+1);};
    const events=['coopt:system-configurations-updated','coopt:configuration-changed'];
    events.forEach(k=>window.addEventListener(k,sync));
    window.addEventListener('coopt:project-replaced',reset);
    return ()=>{events.forEach(k=>window.removeEventListener(k,sync));window.removeEventListener('coopt:project-replaced',reset);};
  },[]);
  const accepted=useAcceptedLensConfiguration(config.id);
  const groups=(accepted?.opticalSubsystems??config.opticalSubsystems??[]).filter((g):g is RowSubsystem=>g.source==='rows');
  const group=groups.find(g=>g.id===groupId)??groups[0];
  const key=group && JSON.stringify([session,config.id,group.id,group.rows.map(surfaceIdentity)]);
  const name=t('Digit check');
  return <section className={'digit-audit lens-constraints '+(phone?'phone-targets':'requirements-section ide-section-card')} aria-label={name}>
    <div className={phone?'phone-target-tools':'ide-toolbar window-commandbar'} role="toolbar" aria-label={name}>
      <button type="button" onClick={back}>‹ {t('Requirements')}</button>
      <strong>{name}</strong>
      <span className="lens-constraint-name">{config.name}{accepted?' · '+labels().accepted:''}</span>
      {groups.length>1 && <select aria-label={t('Optical system')} value={group.id} onChange={e=>setGroupId(e.target.value)}>
        {groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}
      </select>}
    </div>
    {group?<AuditTable key={key} group={group}/>:<p>{labels().noRows}</p>}
  </section>;
}
