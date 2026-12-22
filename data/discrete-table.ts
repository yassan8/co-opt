import type { LensField, LensTarget, LensValue } from './configuration-lens-values';
import { parseCandidateRules, type CandidateRules } from './candidate-schema.ts';
import { parseAllowedValues } from './lens-constraints.ts';

export type GroupColumn = LensTarget & {field: LensField};
export type GroupCandidate = {id: string; values: LensValue[]};
export type DiscreteGroup = {
  id: string;
  enabled: boolean;
  columns: GroupColumn[];
  candidates: GroupCandidate[];
  current: string;
  generator?: CandidateRules;
};

export const maxGroupRows = 4096;
export const maxGroupColumns = 128;
export const maxGroupCells = 131072;
export const maxCsvBytes = 8 * 1024 * 1024;

// Match the optimizer's qualified row IDs. Surface numbers are display labels,
// not keys. In particular a lens inserted above the table must not retarget it.
const encode = (s: string) => encodeURIComponent(s).replace(/\./g,'%2E');
export const rowOwner = (groupId:string, surfaceId:string) => encode(groupId)+'/'+encode(surfaceId);
export function columnKey(c: GroupColumn) {
  return rowOwner(c.groupId,c.surfaceId)+'.'+c.field;
}
const badId = (id: unknown) => typeof id !== 'string' || !id || id !== id.trim() ||
  id.length>160 || /[\x00-\x1f\x7f]/.test(id);

function checkLabel(id: string) {
  if (badId(id) || /^[=+@-]/.test(id))
    throw Error('識別名を確認してください。先頭の = + @ - は使えません。 / Invalid name: '+String(id).slice(0,40));
}

export function checkTable(g: DiscreteGroup) {
  if (!g || typeof g.enabled !== 'boolean') throw Error('グループ形式が不正です。 / Invalid discrete group');
  checkLabel(g.id);
  if (!Array.isArray(g.columns) || !g.columns.length || g.columns.length>maxGroupColumns ||
      !Array.isArray(g.candidates) || !g.candidates.length || g.candidates.length>maxGroupRows ||
      g.candidates.length*g.columns.length>maxGroupCells)
    throw Error(g.id+' · 列数または候補数を確認してください。 / Invalid table size');
  const keys = new Set<string>();
  for (const c of g.columns) {
    if (!c || badId(c.groupId) || badId(c.surfaceId) || typeof c.field!=='string' || !/^[a-zA-Z]\w*$/.test(c.field))
      throw Error(g.id+' · 面と項目を指定してください。 / Invalid column');
    const key = columnKey(c);
    if (keys.has(key)) throw Error(g.id+' · 列が重複しています。 / Duplicate column '+key);
    keys.add(key);
  }
  if (g.generator!==undefined) {
    const plan=parseCandidateRules(g.generator);
    if (plan.variables.some(v=>!keys.has(v.column))) throw Error('Unknown generator column');
  }
  const ids = new Set<string>();
  for (const row of g.candidates) {
    checkLabel(row?.id);
    if (ids.has(row.id)) throw Error(g.id+' · 候補名が重複しています。 / Duplicate candidate '+row.id);
    ids.add(row.id);
    if (!Array.isArray(row.values) || row.values.length!==g.columns.length)
      throw Error(g.id+' / '+row.id+' · 候補の列数が違います。 / Incomplete row');
    for (const [i,c] of g.columns.entries()) {
      const value = row.values[i];
      if (c.field==='material' ? badId(value) || /^[=+@-]/.test(String(value)) : !Number.isFinite(value))
        throw Error(g.id+' / '+row.id+' / '+columnKey(c)+' · 値を確認してください。 / Invalid value');
    }
  }
  if (!ids.has(g.current)) throw Error(g.id+' · 現在候補を指定してください。 / Unknown candidate '+g.current);
}

export function groupValue(field: LensField, input: string): LensValue {
  const s = input.trim();
  if (field==='material' && s) return s;
  if (field!=='material' && s && !/[,、，;；\s]/.test(s)) {
    try {
      const values = parseAllowedValues(s);
      if (values?.length===1) return values[0];
    } catch { /* report the cell below */ }
  }
  throw Error('値を確認してください。 / Missing or invalid value '+s.slice(0,40));
}

// JS numbers are only used for the final optical model. Avoid emitting
// exponent notation in numeric CSV cells and verify the exact handoff.
export function plainDecimal(value:number) {
  const text=String(value);
  if (!/[eE]/.test(text)) return text;
  const [mantissa,exp]=String(Math.abs(value)).split('e');
  const [a,b='']=mantissa.split('.');
  const digits=a+b,cut=a.length+Number(exp);
  const result=cut<=0?'0.'+'0'.repeat(-cut)+digits:
    cut>=digits.length?digits+'0'.repeat(cut-digits.length):digits.slice(0,cut)+'.'+digits.slice(cut);
  return (value<0?'-':'')+result;
}

const quote = (s: LensValue) => typeof s==='number'?plainDecimal(s): /[,"\r\n]/.test(String(s)) ? '"'+String(s).replace(/"/g,'""')+'"' : String(s);
export function groupCsv(g: DiscreteGroup) {
  checkTable(g);
  return [['candidate',...g.columns.map(columnKey)], ...g.candidates.map(r=>[r.id,...r.values])]
    .map(row=>row.map(quote).join(',')+'\r\n').join('');
}

// Do not guess delimiters or silently shift a column after an empty cell.
export function parseValueRows(csv: string) {
  if (typeof csv!=='string' || csv.length>maxCsvBytes || new TextEncoder().encode(csv).length>maxCsvBytes)
    throw Error('CSV は 8 MiB までです。 / CSV too large');
  const rows: string[][] = [];
  const input = csv.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
  let row: string[] = [], value = '', quoted = false, closed = false;
  for (let i=0;i<=input.length;i++) {
    const ch = input[i] ?? '\n';
    if (quoted) {
      if (ch!=='"') value+=ch;
      else if (input[i+1]==='"') { value+='"'; i++; }
      else { closed = true; quoted = false; }
    } else if (ch===',' || ch==='\n') {
      if (ch==='\n' && !row.length && !value && !closed && i===input.length) break;
      row.push(value.trim());
      value=''; closed=false;
      if (row.length>maxGroupColumns+1) throw Error('CSV の列が多すぎます。 / Too many columns');
      if (ch==='\n') {
        rows.push(row);
        row=[];
        if (rows.length>maxGroupRows+1) throw Error('CSV の行が多すぎます。 / Too many rows');
      }
    } else if (ch==='"' && !value && !closed) quoted=true;
    else if (closed || ch==='"') throw Error('CSV の引用符を確認してください。 / Invalid CSV quotes');
    else value+=ch;
  }
  if (quoted) throw Error('CSV の引用符が閉じていません。 / Unclosed CSV field');
  return rows;
}

export function parseGroupCsv(csv: string, id: string, current?: string, enabled=true): DiscreteGroup {
  const [header,...body]=parseValueRows(csv);
  if (header?.[0]!=='candidate' || header.length<2 || !body.length)
    throw Error('CSV の先頭行に candidate と各列名が必要です。 / Missing CSV header or rows');
  const columns = header.slice(1).map(key=>{
    const m=/^([^/]+)\/([^/.]+)\.([a-zA-Z]\w*)$/.exec(key);
    if (!m) throw Error('CSV の列名を確認してください。 / Invalid column '+key);
    return {groupId:decodeURIComponent(m[1]),surfaceId:decodeURIComponent(m[2]),field:m[3] as LensField};
  });
  const candidates=body.map(([name,...cells],i)=>{
    if (cells.length!==columns.length) throw Error('CSV 行 / row '+(i+2)+' · 列数が違います。 / Incomplete row');
    return {id:name,values:cells.map((s,j)=>{
      try { return groupValue(columns[j].field,s); }
      catch (e) { throw Error('CSV '+(i+2)+' / '+header[j+1]+' · '+(e as Error).message); }
    })};
  });
  const group={id,enabled,columns,candidates,current:current??candidates[0].id};
  checkTable(group);
  return group;
}
