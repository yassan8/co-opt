import { useState } from 'react';
import { generateCandidates, type GenerationBlock } from '../../../data/discrete-generation';
import { columnKey, parseValueRows, type DiscreteGroup } from '../../../data/discrete-table';
import { getUiLanguage } from '../../shared/ui-language';

type Props={
  columns:DiscreteGroup['columns'];
  heading:(col:DiscreteGroup['columns'][number])=>string;
  source:object;
  read:()=>DiscreteGroup;
  update:(g:DiscreteGroup)=>void;
};

// One linked block at a time. Applying another block to all rows forms
// the same product as a multi-block workflow request, still in the draft.
export function CandidateGenerator({columns,heading,source,read,update}:Props) {
  const ja=getUiLanguage()==='ja';
  const [selected,select]=useState([0]);
  const [all,setAll]=useState(false);
  const [replace,setReplace]=useState(false);
  const [range,setRange]=useState(false);
  const [text,setText]=useState('');
  const [series,setSeries]=useState(['','', '3']);
  const [error,fail]=useState('');
  const [preview,show]=useState<{source:object;table:DiscreteGroup;sample?:string}|null>(null);
  const chosen=columns.filter((_,i)=>selected.includes(i));
  const numeric=chosen.length===1 && chosen[0].field!=='material';
  const valid=preview?.source===source?preview:null;
  function reset() {fail('');show(null);}
  function prepare() {
    reset();
    try {
      const table=read();
      const keys=chosen.map(columnKey);
      const block:GenerationBlock=range && numeric?{
        columns:keys,start:parseFloat(series[0]),step:parseFloat(series[1]),count:Number(series[2]),
      }:{columns:keys,rows:parseValueRows(text)};
      const result=generateCandidates(table,{base:all?'all':'current',mode:replace?'replace':'append',blocks:[block]});
      const originals=new Set(table.candidates.map(row=>row.id));
      const example=result.candidates.find(r=>!originals.has(r.id))??result.candidates[0];
      show({source,table:result,sample:example.id+' · '+example.values.join(', ')});
    } catch(e) {fail((e as Error).message);}
  }
  return <details className="dg-settings dg-generate">
    <summary>{ja?'候補を生成':'Generate candidates'}</summary>
    <div className="dg-tools" onChange={reset}>
      <label>{ja?'基準':'From'}
        <select data-dg="base" value={all?'all':'current'} onChange={e=>setAll(e.target.value==='all')}>
          <option value="current">{ja?'現在候補':'Current row'}</option>
          <option value="all">{ja?'全候補':'All rows'}</option>
        </select>
      </label>
      <label>{ja?'生成先':'Output'}
        <select data-dg="mode" value={replace?'replace':'append'} onChange={e=>setReplace(e.target.value==='replace')}>
          <option value="append">{ja?'表に追加':'Append'}</option>
          <option value="replace">{ja?'表を置換':'Replace'}</option>
        </select>
      </label>
      <label>{ja?'入力':'Input'}
        <select data-dg="input" value={range && numeric?'range':'rows'} onChange={e=>setRange(e.target.value==='range')}>
          <option value="rows">{ja?'連動する値の一覧':'Linked rows'}</option>
          <option value="range" disabled={!numeric}>{ja?'等間隔の数値':'Numeric series'}</option>
        </select>
      </label>
    </div>
    <div className="dg-tools" onChange={reset}>
      {columns.map((col,i)=><label key={columnKey(col)}>
        <input type="checkbox" checked={selected.includes(i)} data-generate={columnKey(col)}
          onChange={e=>{select(e.target.checked?[...selected,i]:selected.filter(j=>j!==i));setRange(false);}}/>
        {heading(col)}
      </label>)}
    </div>
    <div className="dg-tools" onChange={reset}>
      {range && numeric?(ja?['開始値','刻み幅','件数']:['Start','Step','Count']).map((label,i)=>
        <label key={i}>{label}<input type="number" step={i===2?1:'any'} min={i===2?1:undefined}
          data-series={i} value={series[i]} onChange={e=>setSeries(series.map((v,j)=>i===j?e.target.value:v))}/></label>):
        <label className="dg-block">{ja?'値':'Values'}
          <textarea rows={3} value={text} spellCheck={false} onChange={e=>setText(e.target.value)}
            placeholder={chosen.map(heading).join(', ')}/>
        </label>}
      <button type="button" data-dg="preview" disabled={!chosen.length} onClick={prepare}>{ja?'生成結果を確認':'Preview'}</button>
      {valid && <button type="button" data-dg="insert" onClick={()=>{update(valid.table);reset();}}>{ja?'編集表へ反映':'Update draft'}</button>}
    </div>
    <p>{ja?'チェックした列を左から順に指定します。1行が1組で、列の区切りはカンマです。等間隔は数値列を1つ選ぶと使えます。':
      'Use checked columns in table order. Enter one linked row per line, separated by commas. Select one numeric column to use a series.'}</p>
    {error && <p role="alert">{error}</p>}
    {valid && <p data-dg="generated">{ja?'生成後の表':'Result'}　{valid.table.candidates.length} {ja?'行':'rows'}　·　
      {ja?'現在候補':'Current'} {valid.table.current}<br/>{ja?'例':'Example'}　{valid.sample}</p>}
  </details>;
}
