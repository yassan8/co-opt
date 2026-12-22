import { useEffect, useRef, useState } from 'react';
import { parseCandidateRules, type CandidateRules, type CandidateSource, type CandidateVariable } from '../../../data/candidate-schema';
import { columnKey, groupCsv, type DiscreteGroup, type GroupColumn } from '../../../data/discrete-table';
import { previewCandidates, registerCandidates, type CandidateReport } from '../../../data/candidate-preview';
import { getUiLanguage } from '../../shared/ui-language';

type Props={
  columns:GroupColumn[]; heading:(c:GroupColumn)=>string; source:object;
  saved?:CandidateRules; read:()=>DiscreteGroup; update:(table:DiscreteGroup)=>void;
};
type Field=Omit<CandidateVariable,'digits'|'places'> & {digits?:string;places?:string};
type Draft={
  fields:Field[];all:boolean;append:boolean;counts:(number|null)[];total?:number;conditions:string;
  limit:number;nodes:number;
};
type Preview={source:object;table:DiscreteGroup;plan:CandidateRules;report:CandidateReport};
const numName=(i:number)=>'X'+(i+1);
const options=(items:string[][])=>items.map(([key,label])=><option key={key} value={key}>{label}</option>);
function initial(columns:GroupColumn[],saved?:CandidateRules):Draft {
  const fields:Field[]=saved?saved.variables.map(v=>({...v,digits:v.digits?.join(','),places:v.places?.join(',')})):
    [{name:numName(0),column:columnKey(columns[0]),source:{kind:'table'}}];
  return {fields,all:saved?.base==='all',append:saved?.mode==='append',counts:saved?.counts??Array(10).fill(null),
    total:saved?.totalDigits,conditions:saved?.constraints?.join('\n')??'',limit:saved?.limit??64,nodes:saved?.maxNodes??200000};
}
const values=(text?:string)=>text?.trim()?text.trim().split(/[\s,、，]+/).map(Number):undefined;
function rules(d:Draft){
  return parseCandidateRules({
    variables:d.fields.map(v=>({...v,digits:values(v.digits),places:values(v.places),
      source:v.source.kind==='list'?{...v.source,values:v.source.values.join('\n').trim().split(/[\s,、，]+/)}:v.source})),
    base:d.all?'all':'current',mode:d.append?'append':'replace',
    counts:d.counts.some(x=>x!==null)?d.counts:undefined,totalDigits:d.total,
    constraints:d.conditions.split(/\r?\n/).map(s=>s.trim()).filter(Boolean),limit:d.limit,maxNodes:d.nodes,
  });
}
function defaultSource(kind:CandidateSource['kind']):CandidateSource {
  switch(kind){
    case 'linear': return {kind,start:'',step:'',count:5};
    case 'geometric':return {kind,start:'',ratio:'2',count:5};
    case 'preferred':return {kind,series:'R10',first:0,last:1};
    case 'digits':return {kind};
    case 'formula':return {kind,expression:'ROUND(BASE, 2)',count:1};
    case 'list':return {kind,values:[]};
    case 'table':return {kind};
  }
}

export function CandidateRulesEditor({columns,heading,source,saved,read,update}:Props) {
  const numeric=columns.filter(c=>c.field!=='material');
  if (!numeric.length) return null;
  return <RulesPanel {...{columns,heading,source,saved,read,update}} numeric={numeric}/>;
}

function RulesPanel({columns,heading,source,saved,read,update,numeric}:Props&{numeric:GroupColumn[]}) {
  const ja=getUiLanguage()==='ja';
  const tr=(a:string,b:string)=>ja?a:b;
  const [d,set]=useState(()=>initial(numeric,saved));
  const [which,select]=useState(0);
  const [next,choose]=useState('');
  const [busy,wait]=useState(false);
  const [partial,ack]=useState(false);
  const [reply,show]=useState<Preview|null>(null);
  const [error,fail]=useState('');
  const pending=useRef<AbortController|null>(null);
  const current=reply && reply.source===source?reply:null;
  const report=current?.report,stats=report?.stats;
  const i=Math.min(d.fields.length-1,which),field=d.fields[i];
  const origin=field.source;
  const remaining=numeric.filter(c=>!d.fields.some(f=>f.column===columnKey(c)));
  const key=remaining.find(c=>columnKey(c)===next)??remaining[0];
  const fcol=numeric.find(c=>columnKey(c)===field.column)!;
  const named=(f:Field)=>f.name+' · '+heading(numeric.find(c=>columnKey(c)===f.column)!);
  const stop=()=>pending.current?.abort();
  useEffect(()=>()=>{pending.current?.abort();},[]);
  useEffect(()=>{
    stop();show(null);ack(false);fail('');
  },[source]);
  useEffect(()=>{set(initial(numeric,saved));select(0);},[saved]);
  function change(changes:Partial<Draft>) {
    show(null);fail('');ack(false);set({...d,...changes});
  }
  function edit(changes:Partial<Field>){
    change({fields:d.fields.map((v,j)=>i===j?{...v,...changes}:v)});
  }
  function series(changes:Partial<CandidateSource>) {
    edit({source:{...origin,...changes} as CandidateSource});
  }
  function add(cols:GroupColumn[]){
    const fields=d.fields.slice();
    for(const c of cols) {
      let n=0;
      while(fields.some(f=>f.name.toUpperCase()===numName(n)))n++;
      fields.push({column:columnKey(c),name:numName(n),source:{kind:'table'}});
    }
    change({fields});select(d.fields.length);
  }
  async function prepare(){
    fail('');show(null);ack(false);wait(true);
    const controller=new AbortController();
    pending.current=controller;
    try {
      const table=read(),plan=rules(d);
      const report=await previewCandidates(table,plan,controller.signal);
      if (!controller.signal.aborted) show({source,table,plan,report});
    }catch(e){
      if (!controller.signal.aborted)fail((e as Error).message);
    }finally{
      if (pending.current===controller){pending.current=null;wait(false);}
    }
  }
  function apply(saveCsv=false) {
    if (!current) return;
    try {
      const table=registerCandidates(current.table,current.plan,current.report,partial);
      if (saveCsv) {
        const a=document.createElement('a');
        a.download='candidates.csv';
        a.href=URL.createObjectURL(new Blob(['\uFEFF',groupCsv(table)],{type:'text/csv;charset=utf-8'}));
        a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
      } else {
        update(table);show(null);
      }
    }catch(e){fail((e as Error).message);}
  }
  const input=(key:'name'|'min'|'max'|'step'|'origin'|'reference'|'scale'|'weight'|'digits'|'places'|'allowed',
    label:string,hint?:string)=><label>{label}<input data-rule={key} type="text" value={field[key]??''}
      placeholder={hint} spellCheck={false} onChange={e=>edit({[key]:e.target.value||undefined})}/></label>;
  const numericInput=(key:'limit'|'nodes'|'total',label:string,max:number)=>
    <label>{label}<input type="number" data-rule={key} min="1" step="1" max={max} value={d[key]??''}
      onChange={e=>change({[key]:e.target.value?Number(e.target.value):undefined})}/></label>;
  const canApply=!!current && !!report?.rows.length && (!stats?.workLimitReached || partial);
  return <details className="dg-settings dg-rules">
    <summary>{tr('数式・数字による候補生成','Generate with MATH and digit rules')}</summary>
    <fieldset disabled={busy}>
      <div className="dg-tools">
        <label>{tr('追加する列','Column')}<select data-rule="column" disabled={!key}
          value={key?columnKey(key):''} onChange={e=>choose(e.target.value)}>
          {options(remaining.map(c=>[columnKey(c),heading(c)]))}
        </select></label>
        <button type="button" data-rule="add" disabled={!key || d.fields.length>=64} onClick={()=>add([key])}>{tr('変数を追加','Add variable')}</button>
        <button type="button" data-rule="add-all" disabled={!remaining.length || numeric.length>64}
          onClick={()=>add(remaining)}>{tr('全数値列を追加','Add all numeric columns')}</button>
      </div>
      <div className="dg-tools dg-rule-line">
        <label>{tr('編集する変数','Variable')}<select data-rule="variable" value={i} onChange={e=>select(Number(e.target.value))}>
          {options(d.fields.map((v,j)=>[String(j),named(v)]))}
        </select></label>
        {input('name',tr('式の名前','Name'))}
        <label>{tr('候補源','Source')}<select data-rule="kind" value={origin.kind}
          onChange={e=>edit({source:defaultSource(e.target.value as CandidateSource['kind'])})}>
          {options([['table',tr('候補表・カタログ','Linked table')],['linear',tr('等間隔','Linear')],
            ['geometric',tr('等比間隔','Geometric')],['preferred',tr('標準数列','Preferred numbers')],
            ['list',tr('指定値・原器','List or gauges')],['digits',tr('数字の組み合わせ','Digit combinations')],['formula',tr('数式','MATH')]])}
        </select></label>
        <button type="button" disabled={d.fields.length===1} onClick={()=>{
          change({fields:d.fields.filter((_,j)=>j!==i)});select(Math.max(i-1,0));
        }}>{tr('変数を外す','Remove variable')}</button>
      </div>
      <div className="dg-tools">
        {origin.kind==='table'&&<span>{tr('基準にする各行の値を維持。硝材など未指定の列も同じ行から取得します。','Use the source row as is, including glass and other unselected columns.')}</span>}
        {origin.kind==='list'&&<label className="dg-rule-wide">{tr('指定値','Values')}
          <textarea data-rule="list" rows={2} value={origin.values.join('\n')} spellCheck={false}
            placeholder={tr('1行1件。半径0は平面','One value per line. Radius 0 is a plane.')}
            onChange={e=>series({values:e.target.value.split(/\r?\n/)})}/>
        </label>}
        {origin.kind==='formula'&&<label className="dg-rule-wide">{tr('数式','Expression')}
          <input data-rule="formula" value={origin.expression} spellCheck={false}
            onChange={e=>series({expression:e.target.value})}/>
        </label>}
        {origin.kind==='preferred'&&<>
          <label>{tr('系列','Series')}<select value={origin.series} data-rule="series"
            onChange={e=>series({series:e.target.value as typeof origin.series})}>
            {options(['R5','R10','R20','R40'].map(k=>[k,k]))}
          </select></label>
          <label>{tr('10の指数','Decades')}<input data-rule="first" type="number" value={origin.first} min={-24} max={24}
            onChange={e=>series({first:Number(e.target.value)})}/>–
            <input data-rule="last" type="number" value={origin.last} min={-24} max={24}
              onChange={e=>series({last:Number(e.target.value)})}/></label>
        </>}
        {(origin.kind==='linear'||origin.kind==='geometric')&&<>
          <label>{tr('開始値','Start')}<input data-rule="start" value={origin.start} onChange={e=>series({start:e.target.value})}/></label>
          {origin.kind==='linear'?<label>{tr('増分','Increment')}<input data-rule="increment" value={origin.step}
            onChange={e=>series({step:e.target.value})}/></label>:
            <label>{tr('公比','Ratio')}<input data-rule="ratio" value={origin.ratio} onChange={e=>series({ratio:e.target.value})}/></label>}
        </>}
        {(origin.kind==='linear'||origin.kind==='geometric'||origin.kind==='formula')&&
          <label>{tr('件数','Count')}<input data-rule="count" type="number" min="1" max={50000} value={origin.count??1}
            onChange={e=>series({count:Number(e.target.value)})}/></label>}
        {origin.kind==='digits'&&<span>{tr('桁数と小数点以下の桁数を指定します。例　2.35 は 3 桁、小数 2 桁。','Supply lengths and decimal places. 2.35 has length 3 and 2 decimal places.')}</span>}
      </div>
      <div className="dg-tools">
        <label>{tr('符号','Sign')}<select data-rule="sign" value={field.sign??'any'} onChange={e=>edit({sign:e.target.value as Field['sign']})}>
          {options([['any',tr('指定なし','Any')],['positive','> 0'],['negative','< 0'],['nonnegative','≥ 0'],['nonpositive','≤ 0']])}
        </select></label>
        {input('min',tr('最小','Min'))}{input('max',tr('最大','Max'))}
        {input('step',tr('許容刻み','Grid step'))}{input('origin',tr('刻みの起点','Grid origin'),'0')}
      </div>
      <div className="dg-tools">
        {input('digits',tr('桁数','Lengths'),'2,3')}{input('places',tr('小数点以下','Decimal places'),'0,1')}
        {input('allowed',tr('使用可能数字','Allowed digits'),'0123456789')}
      </div>
      <div className="dg-tools">
        <label>{tr('距離','Distance')}<select data-rule="metric" value={field.metric??'value'}
          onChange={e=>edit({metric:e.target.value as Field['metric']})}>
          <option value="value">{tr('値','Value')}</option>
          {fcol.field.startsWith('radius')&&<option value="curvature">{tr('曲率 1/R','Curvature 1/R')}</option>}
        </select></label>
        {input('reference',tr('基準値','Reference'),tr('現在値','Current'))}
        {input('scale',tr('正規化幅','Scale'),'1')}{input('weight',tr('重み','Weight'),'1')}
      </div>
      <div className="dg-tools dg-rule-line">
        <label className="dg-rule-wide">{tr('条件式','Conditions')}
          <textarea rows={2} data-rule="constraints" spellCheck={false} value={d.conditions} onChange={e=>change({conditions:e.target.value})}
            placeholder={tr('1行ごとに条件を指定。例　X1 + X2 = 5','One condition per line, e.g. X1 + X2 = 5')}/>
        </label>
      </div>
      <details className="dg-functions">
        <summary>{tr('式の書き方・使用できる関数','MATH syntax and functions')}</summary>
        <p>{d.fields.map(named).join('　/　')}</p>
        <p>{tr('数式では BASE が同じ行の元の値、REF が基準値、I が 0 からの連番です。変数名は英数字、先頭は英字です。',
          'In a formula BASE is the source value, REF the reference and I starts at zero. Variable names start with a letter.')}</p>
        <p><code>+ - * / % ^　= != &lt; &gt; &lt;= &gt;=　&amp;&amp; || !　IF　ABS　SIGN　MIN　MAX　INT　MOD　ROUND　FLOOR　CEIL　DIGIT　DIGITCOUNT　NDIGITS　ALLDIFFERENT　INSET</code></p>
        <p>{tr('左から1桁目を DIGIT(X1,1) で取得。0.5 は 05、2.40 は 24、平面は 0。負号と小数点は数えません。割り切れない候補は ROUND で桁を指定してください。',
          'DIGIT(X1,1) is the leftmost digit. 0.5 gives 05, 2.40 gives 24, and a plane gives 0. Signs and decimal points are ignored. Use ROUND for repeating decimals.')}</p>
      </details>
      <div className="dg-tools dg-counts">
        <span>{tr('各数字の回数','Counts')}</span>
        {d.counts.map((v,j)=><label key={j}>{j}
          <input type="number" min={0} max={4096} data-digit={j} value={v??''}
            onChange={e=>change({counts:d.counts.map((x,k)=>k===j?e.target.value===''?null:Number(e.target.value):x)})}/>
        </label>)}
        <button type="button" onClick={()=>change({counts:Array(10).fill(1)})}>{tr('各1回','Once each')}</button>
        <button type="button" onClick={()=>change({counts:Array(10).fill(null)})}>{tr('回数を解除','Clear counts')}</button>
      </div>
      <div className="dg-tools">
        {numericInput('total',tr('合計桁数','Total digits'),4096)}
        {numericInput('limit',tr('候補数の上限','Keep best'),4096)}
        {numericInput('nodes',tr('探索の上限','Node limit'),5000000)}
      </div>
      <div className="dg-tools">
        <label>{tr('基準にする行','Source rows')}<select data-rule="base" value={d.all?'all':'current'} onChange={e=>change({all:e.target.value==='all'})}>
          <option value="current">{tr('現在候補','Current row')}</option>
          <option value="all">{tr('全候補','All rows')}</option>
        </select></label>
        <label>{tr('生成先','Output')}<select data-rule="mode" value={d.append?'append':'replace'} onChange={e=>change({append:e.target.value==='append'})}>
          <option value="replace">{tr('表を置換','Replace')}</option>
          <option value="append">{tr('表に追加','Append')}</option>
        </select></label>
        <button type="button" data-rule="preview" className="window-primary-action" onClick={prepare}>{tr('候補を計算','Preview candidates')}</button>
      </div>
    </fieldset>
    {busy&&<div className="dg-tools"><span role="status">{tr('候補を計算中','Generating candidates')}</span>
      <button type="button" data-rule="stop" onClick={stop}>{tr('停止','Stop')}</button></div>}
    {error&&<p role="alert">{error}</p>}
    {current && report && stats && <>
      <p data-rule="stats" role="status">
        {report.engine==='native-rust'?'Native Rust':'Rust-WASM'}　·　
        {tr('候補','Rows')} {report.rows.length}　·　{tr('探索数','Nodes')} {stats.nodes}　·　
        {tr('枝刈り','Pruned')} {stats.pruned+stats.distancePruned}　·　{tr('重複','Duplicates')} {stats.duplicates}
        {stats.workLimitReached?tr('　探索上限で打ち切り。順位は暫定です。','　Stopped at node limit. Rankings are partial.'):
          (stats.resultLimitReached||stats.distancePruned>0)?tr('　上位候補のみ','　Top results only'):tr('　探索完了','　Search completed')}
        {stats.invalid>0&&<><br/>{tr('無効な式・値','Invalid values')} {stats.invalid}　{stats.firstError}</>}
      </p>
      {report.rows.length===0?<p>{tr('条件に合う候補がありません。','No matching rows.')}</p>:<>
        <div className="dg-grid dg-ranked"><table><thead><tr>
          <th>{tr('順位','Rank')}</th><th>{tr('距離','Distance')}</th><th>{tr('元の行','Source row')}</th>
          {columns.map(c=><th key={columnKey(c)}>{heading(c)}</th>)}<th>{tr('使用数字','Digits')}</th>
        </tr></thead><tbody>
          {report.rows.slice(0,10).map((r,k)=><tr key={k}><td>{k+1}</td><td>{Number(r.distance.toPrecision(7))}</td>
            <td>{current.table.candidates[r.from].id}</td>{r.row.map((v,n)=><td key={n}>{v}</td>)}<td>{r.digits.join(' · ')}</td></tr>)}
        </tbody></table></div>
        {report.rows.length>10 && <p>{tr('上位10件を表示中。編集表とCSVには全候補を反映します。','Showing the first 10. The draft and CSV include all returned rows.')}</p>}
        <div className="dg-tools">
          {stats.workLimitReached&&<label><input type="checkbox" data-rule="partial" checked={partial} onChange={e=>ack(e.target.checked)}/>
            {tr('途中の結果を使用する','Accept partial results')}</label>}
          <button type="button" data-rule="register" disabled={!canApply} onClick={()=>apply()}>{tr('候補表に反映','Update draft')}</button>
          <button type="button" data-rule="export" disabled={!canApply} onClick={()=>apply(true)}>{tr('生成表をCSV保存','Save generated CSV')}</button>
          <span>{tr('設計への反映は［一括適用］で確定します。','Use Apply groups to commit.')}</span>
        </div>
      </>}
    </>}
  </details>;
}
