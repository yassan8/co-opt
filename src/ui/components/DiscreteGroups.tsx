import { useEffect, useRef, useState } from 'react';
import { groupSearchSettings, type GroupSearchSettings } from '../../../optimization/discrete-search';
import { getActiveConfiguration } from '../../../data/table-configuration';
import { lensFieldLabels } from '../../../data/configuration-lens-values';
import { groupColumns } from '../../../data/discrete-groups';
import { checkTable, columnKey, groupCsv, groupValue, maxCsvBytes, maxGroupRows, parseGroupCsv,
  type DiscreteGroup } from '../../../data/discrete-table';
import { commitGroupTables, groupRevision } from '../../app/discrete-group-session';
import { useLensOptimizationRunning } from '../../app/optimizer-lens-preview';
import { getUiLanguage, uiText as t } from '../../shared/ui-language';
import { CandidateRulesEditor } from './CandidateRulesEditor';
import { CandidateGenerator } from './CandidateGenerator';
import './DiscreteGroups.css';

const labels=()=>getUiLanguage()==='ja'?{
  add:'グループを追加', remove:'グループを削除', group:'グループ', name:'グループ名', enabled:'有効',
  surface:'面', field:'項目', addColumn:'列を追加', dropColumn:'列を削除', row:'候補名', rowAdd:'候補を追加',
  dropRow:'候補を削除', selected:'現在候補', off:'無効', empty:'同時に切り替える面と項目を列に追加してください。',
  load:'CSV読込', save:'CSV保存', undo:'取消', apply:'一括適用', saved:'適用しました。', changes:'未適用',
  prev:'前のページ', next:'次のページ', file:'CSV は UTF-8、先頭列は candidate です。',
  hint:'有効なグループの現在候補を行単位で適用します。対象のセルは連続最適化中も固定されます。',
  newId:'部品', noFields:'追加できる項目がありません。', defaultRow:'候補', locked:'現在は読み取り専用です。',
  reading:'読込中', stale:'編集中に光学系が変更されました。取消で再読込してください。',
}:{
  add:'Add group', remove:'Delete group', group:'Group', name:'Group name', enabled:'Enabled',
  surface:'Surface', field:'Parameter', addColumn:'Add column', dropColumn:'Remove column', row:'Candidate ID',
  rowAdd:'Add candidate', dropRow:'Delete candidate', selected:'Current', off:'Off',
  empty:'Add columns for the surfaces and parameters to change together.',
  load:'Import CSV', save:'Export CSV', undo:'Cancel', apply:'Apply groups', saved:'Applied.', changes:'Unsaved',
  prev:'Previous page', next:'Next page', file:'Use UTF-8 CSV with candidate as the first column.',
  hint:'Apply one whole row per enabled group. Its cells stay fixed during continuous optimization.',
  newId:'Unit', noFields:'No parameters available.', defaultRow:'Candidate', locked:'Read-only.',
  reading:'Loading', stale:'The lens changed. Cancel to reload the table.',
};

type Draft=Omit<DiscreteGroup,'current'> & {selected:number};
const draft=(g:DiscreteGroup):Draft=>({id:g.id,enabled:g.enabled,columns:g.columns,candidates:g.candidates,generator:g.generator,
  selected:g.candidates.findIndex(r=>r.id===g.current)});
function complete({selected,...group}:Draft):DiscreteGroup {
  const candidates=group.candidates.map(row=>({id:row.id.trim(),values:row.values.map((v,i)=>{
    try {return groupValue(group.columns[i].field,String(v));}
    catch (e) {throw Error(group.id+' / '+row.id+' / '+columnKey(group.columns[i])+' · '+(e as Error).message);}
  })}));
  const result={...group,id:group.id.trim(),candidates,current:candidates[selected]?.id};
  checkTable(result);
  return result;
}

function unused(prefix:string,list:{id:string}[]) {
  let i=1;
  while(list.some(item=>item.id===prefix+' '+i)) i++;
  return prefix+' '+i;
}
function read() {
  const config=getActiveConfiguration();
  return {config,revision:groupRevision(config),search:groupSearchSettings(config.discreteSearch),groups:(config.discreteGroups??[]).map(draft)};
}

function SearchSettings({value,disabled,change}:{value:GroupSearchSettings;disabled:boolean;change:(s:GroupSearchSettings)=>void}) {
  const ja=getUiLanguage()==='ja';
  const numeric=(name:Exclude<keyof GroupSearchSettings,'strategy'>,label:string,min:number,max:number)=>
    <label>{label}<input type="number" min={min} max={max} step="1" data-dg={name} value={value[name]??''}
      placeholder={name==='iterations'?(ja?'計算法の設定':'Auto'):undefined}
      onChange={e=>change({...value,[name]:e.target.value===''?undefined:Number(e.target.value)})}/></label>;
  return <details className="dg-settings">
    <summary>{ja?'交換と再最適化':'Exchange and reoptimization'}</summary>
    <fieldset disabled={disabled}>
      <div className="dg-tools">
        <label>{ja?'候補の選択':'Selection'}
          <select value={value.strategy} data-dg="strategy"
            onChange={e=>change({...value,strategy:e.target.value as GroupSearchSettings['strategy']})}>
            <option value="sensitivity">{ja?'感度で絞り込み':'Sensitivity'}</option>
            <option value="exhaustive">{ja?'範囲内を全列挙':'Enumerate neighborhood'}</option>
          </select>
        </label>
        {numeric('maxChanges',ja?'同時変更グループ数':'Max simultaneous groups',1,8)}
        {numeric('maxCandidates',ja?'交換候補数の上限':'Exchange candidates',1,512)}
        {value.strategy==='sensitivity' && numeric('probes',ja?'感度測定数／グループ':'Probes per group',1,512)}
        {numeric('passes',ja?'交換の反復数':'Passes',1,8)}
        {numeric('iterations',ja?'再最適化の反復数':'Fit iterations',0,1000)}
      </div>
      <p>{ja?'手法は［最適化］の［計算法］で選びます。反復数は空欄で［最大反復回数］を使用し、0 で離散交換だけを行います。必須制約は毎回確認します。':
        'Select the solver in Optimize. Leave fit iterations blank to use Max iterations or enter 0 to exchange rows only. Required constraints are always checked.'}</p>
    </fieldset>
  </details>;
}

const pageSize=20;
export function DiscreteGroups({back}:{back:()=>void}) {
  const l=labels();
  const [{config,revision,groups,search},setModel]=useState(read);
  const [index,select]=useState(0);
  const [offset,page]=useState(0);
  const [face,setFace]=useState('');
  const [key,setKey]=useState('');
  const [dirty,setDirty]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,fail]=useState('');
  const [note,info]=useState('');
  const input=useRef<HTMLInputElement>(null);
  const running=useLensOptimizationRunning();
  const locked=running || !!config.metadata?.locked;
  const slot=Math.min(index,groups.length-1);
  const g=groups[slot];
  const all=groupColumns(config);
  const faceId=(entry:typeof all[number])=>JSON.stringify([entry.column.groupId,entry.column.surfaceId]);
  const faces=[...new Map(all.map(entry=>[faceId(entry),entry])).entries()];
  const firstLens=all.find(e=>e.column.field==='radius' && Number.isFinite(e.value));
  const currentFace=faces.find(([id])=>id===face)?.[0]??(firstLens?faceId(firstLens):faces[0]?.[0]);
  const fields=all.filter(entry=>faceId(entry)===currentFace && !g?.columns.some(c=>columnKey(c)===columnKey(entry.column)));
  const next=fields.find(e=>columnKey(e.column)===key)??fields.find(e=>e.column.field==='radius')??fields[0];
  const start=g?Math.max(0,Math.min(offset,Math.floor((g.candidates.length-1)/pageSize)*pageSize)):0;
  const heading=(c:DiscreteGroup['columns'][number])=>{
    const entry=all.find(e=>columnKey(e.column)===columnKey(c));
    return entry?((config.opticalSubsystems?.length??0)>1?entry.system+' ':'')+entry.surface+' '+t(lensFieldLabels[c.field]??c.field):columnKey(c);
  };
  function reset() {
    setModel(read()); setDirty(false); fail(''); info(''); page(0);
  }
  useEffect(()=>{
    const sync=()=>{
      if (!dirty) reset();
      else if (revision!==read().revision) fail(labels().stale);
    };
    for (const event of ['coopt:system-configurations-updated','coopt:configuration-changed','coopt:project-replaced'])
      window.addEventListener(event,sync);
    return ()=>{
      for (const event of ['coopt:system-configurations-updated','coopt:configuration-changed','coopt:project-replaced'])
        window.removeEventListener(event,sync);
    };
  },[dirty,revision]);
  function change(list:Draft[],i=slot) {
    setModel({config,revision,groups:list,search}); select(Math.max(i,0)); setDirty(true); info(''); fail('');
  }
  function patch(parts:Partial<Draft>) {
    change(groups.map((item,i)=>i===slot?{...item,...parts}:item));
  }
  function add() {
    const first={id:l.defaultRow+' 1',values:[]};
    change([...groups,{id:unused(l.newId,groups),enabled:true,columns:[],candidates:[first],selected:0}],groups.length);
    page(0);
  }
  function apply() {
    try {
      commitGroupTables(revision,groups.map(complete),groupSearchSettings(search));
      reset(); info(l.saved);
    } catch (e) { fail((e as Error).message); }
  }
  async function load(file:File) {
    setBusy(true);
    try {
      if (file.size>maxCsvBytes) throw Error('CSV > 8 MiB');
      const csv=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
      const group=parseGroupCsv(csv,g?.id??unused(l.newId,groups),undefined,g?.enabled??true);
      if (revision!==read().revision) throw Error(l.stale);
      const prev=g?.candidates[g.selected]?.id;
      if (prev && group.candidates.some(r=>r.id===prev)) group.current=prev;
      if (g) patch(draft(group)); else change([draft(group)],0);
      page(0);
    } catch (e) {fail((e as Error).message);}
    finally {setBusy(false);}
  }
  function save() {
    try {
      const a=document.createElement('a');
      a.href=URL.createObjectURL(new Blob(['\uFEFF',groupCsv(complete(g))],{type:'text/csv;charset=utf-8'}));
      a.download=g.id.replace(/[\\/:*?"<>|]/g,'_')+'.csv';
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),10000);
      fail('');
    } catch(e){fail((e as Error).message);}
  }
  return <section className="discrete-groups requirements-section ide-section-card" aria-label={t('Discrete variable groups')}>
    <div className="ide-toolbar window-commandbar dg-tools" role="toolbar">
      <button type="button" onClick={back} disabled={busy}>‹ {t('Requirements')}</button>
      <strong>{t('Discrete variable groups')}</strong>
      <span className="dg-sub">{config.name}</span>
      <button type="button" onClick={reset} disabled={busy || !dirty}>{l.undo}</button>
      <button type="button" className="window-primary-action" onClick={apply} disabled={busy || locked || !dirty}>{l.apply}</button>
    </div>
    <div role={error?'alert':'status'} className="dg-status">
      {error || (locked?l.locked:busy?l.reading:dirty?l.changes:note)}
    </div>
    <div className="dg-scroll">
      <div className="dg-tools">
        {g && <select aria-label={l.group} value={slot} disabled={busy} onChange={e=>{select(Number(e.target.value));page(0);}}>
          {groups.map((item,i)=><option key={i} value={i}>{item.id} · {item.enabled?item.candidates[item.selected]?.id:l.off}</option>)}
        </select>}
        <button type="button" disabled={locked || busy || groups.length>=128} onClick={add}>{l.add}</button>
        {g && <button type="button" disabled={locked || busy} onClick={()=>{change(groups.filter((_,i)=>i!==slot));page(0);}}>{l.remove}</button>}
        <input type="file" ref={input} hidden accept=".csv,text/csv" onChange={e=>{
          const f=e.target.files?.[0]; if(f) void load(f); e.target.value='';
        }}/>
        <button type="button" title={l.file} disabled={locked || busy} onClick={()=>input.current?.click()}>{l.load}</button>
        <button type="button" disabled={!g || busy || !g.columns.length} onClick={save}>{l.save}</button>
      </div>
      {g && <SearchSettings value={search} disabled={busy || locked} change={next=>{
        setModel({config,revision,groups,search:next});setDirty(true);info('');fail('');
      }}/>}
      {!g && <p>{l.hint}</p>}
      {g && <fieldset disabled={busy || locked}>
        <div className="dg-tools">
          <label>{l.name}<input value={g.id} onChange={e=>patch({id:e.target.value})}/></label>
          <label><input type="checkbox" checked={g.enabled} onChange={e=>patch({enabled:e.target.checked})}/>{l.enabled}</label>
          <span>{l.selected}　{g.candidates[g.selected]?.id}</span>
        </div>
        <div className="dg-tools">
          <label>{l.surface}<select data-dg="surface" value={currentFace??''} onChange={e=>{setFace(e.target.value);setKey('');}}>
            {faces.map(([id,entry])=><option key={id} value={id}>{entry.system} · {entry.surface}</option>)}
          </select></label>
          <label>{l.field}<select data-dg="field" value={next?columnKey(next.column):''} onChange={e=>setKey(e.target.value)}>
            {fields.map(e=><option key={columnKey(e.column)} value={columnKey(e.column)}>{t(lensFieldLabels[e.column.field]??e.column.field)} · {e.value}</option>)}
          </select></label>
          <button type="button" disabled={!next} onClick={()=>patch({columns:[...g.columns,next.column],
            candidates:g.candidates.map(r=>({...r,values:[...r.values,next.value==='INF' && next.column.field.startsWith('radius')?0:next.value]}))})}>{l.addColumn}</button>
          {!next && <small>{l.noFields}</small>}
        </div>
        {g.columns.length===0?<p>{l.empty}</p>:<>
          <CandidateGenerator key={JSON.stringify([slot,g.columns.map(columnKey)])} columns={g.columns} heading={heading}
            source={g} read={()=>complete(g)} update={group=>{patch(draft(group));page(0);}}/>
          <CandidateRulesEditor key={JSON.stringify([slot,g.columns.map(columnKey)])} columns={g.columns}
            heading={heading} source={g} saved={g.generator} read={()=>complete(g)} update={group=>{patch(draft(group));page(0);}}/>
          <div className="dg-grid">
            <table><thead><tr><th>{l.selected}</th><th>{l.row}</th>
              {g.columns.map((c,j)=><th key={columnKey(c)} title={columnKey(c)}>{heading(c)}
                <button type="button" aria-label={l.dropColumn+' '+heading(c)} onClick={()=>patch({columns:g.columns.filter((_,col)=>col!==j),
                  generator:g.generator?.variables.some(v=>v.column===columnKey(c))?undefined:g.generator,
                  candidates:g.candidates.map(r=>({...r,values:r.values.filter((_,col)=>col!==j)}))})}>×</button>
              </th>)}<th/></tr></thead>
              <tbody>{g.candidates.slice(start,start+pageSize).map((r,local)=>{
                const i=start+local;
                const edit=(item:typeof r)=>patch({candidates:g.candidates.map((old,n)=>i===n?item:old)});
                return <tr key={i} aria-selected={i===g.selected}>
                  <td><input type="radio" aria-label={l.selected+' '+r.id} checked={i===g.selected} onChange={()=>patch({selected:i})}/></td>
                  <td><input aria-label={l.row+' '+(i+1)} value={r.id} onChange={e=>edit({...r,id:e.target.value})}/></td>
                  {g.columns.map((c,j)=><td key={columnKey(c)}>
                    <input className={c.field==='material'?'':'dg-number'} data-column={columnKey(c)}
                      aria-label={r.id+' '+heading(c)} value={r.values[j]} onChange={e=>{
                        const values=r.values.slice(); values[j]=e.target.value; edit({...r,values});
                      }}/>
                  </td>)}
                  <td><button type="button" disabled={g.candidates.length===1} aria-label={l.dropRow+' '+r.id}
                    onClick={()=>patch({candidates:g.candidates.filter((_,n)=>i!==n),
                      selected:g.selected>i?g.selected-1:Math.min(g.selected,g.candidates.length-2)})}>×</button></td>
                </tr>;
              })}</tbody>
            </table>
          </div>
          <div className="dg-tools">
            <button type="button" disabled={g.candidates.length>=maxGroupRows} onClick={()=>{
              patch({candidates:[...g.candidates,{id:unused(l.defaultRow,g.candidates),values:g.candidates[g.selected].values.slice()}]});
              page(Math.floor(g.candidates.length/pageSize)*pageSize);
            }}>{l.rowAdd}</button>
            {g.candidates.length>pageSize && <>
              <button type="button" aria-label={l.prev} disabled={!start} onClick={()=>page(start-pageSize)}>‹</button>
              {start+1}–{Math.min(start+pageSize,g.candidates.length)} / {g.candidates.length}
              <button type="button" aria-label={l.next} disabled={start+pageSize>=g.candidates.length} onClick={()=>page(start+pageSize)}>›</button>
            </>}
            <span className="dg-sub">{g.enabled?l.hint:l.off}</span>
          </div>
        </>}
      </fieldset>}
    </div>
  </section>;
}
