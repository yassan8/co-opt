// Textual audit of prescription values. It is intentionally independent of
// the merit function, variable updates, display precision and locale.
export type DigitField = 'radius' | 'thickness';
export type DigitRef = {row:number; field:DigitField};
export type DigitGroup = {kind:'lens'|'stop'|'dummy'|'selection'|'unpaired'; refs:DigitRef[]};
export type DigitRow = Record<string,unknown>;
export type DigitEntry = DigitRef & {raw:string; text:string; digits:string; adjusted:boolean; invalid:boolean};
const allDigits = '0123456789';
const infinite = /^[+-]?(?:inf(?:inity)?|∞)$/i;

// Expand exponent notation using decimal text. A long literal must never
// become a different decimal merely because the UI normally shows 6 places.
function decimal(raw:string):string|null {
  if (raw.length>512) return null;
  const match=/^[+-]?(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!match) return null;
  const exponent=Number(match[4]??0);
  if (Math.abs(exponent)>324) return null;
  const integer=match[1]??'', digits=integer+(match[2]??match[3]??'');
  const split=integer.length+exponent;
  const left=(split<=0?'0':digits.slice(0,split)+'0'.repeat(Math.max(0,split-digits.length))).replace(/^0+(?=\d)/,'');
  const right=('0'.repeat(Math.max(0,-split))+digits.slice(Math.max(0,split))).replace(/0+$/,'');
  return right?left+'.'+right:left;
}

// Only remove an unmistakable trailing run of zeroes or nines. Its place
// value, not the target digit count, bounds the correction to 1e-7 mm.
// Never collapse a positive thickness or a tiny finite radius to zero.
function withoutNoise(value:string):string {
  const [left,frac='']=value.split('.');
  if (frac.length<7) return value;
  const tail=/^(.*?)(0{4,}1|9{5,}|0{12,}\d{1,2}|9{12,}\d{1,2})$/.exec(frac);
  if (!tail) return value;
  const places=tail[1].length;
  const scale=frac.length-places;
  const up=tail[2][0]==='9';
  const distance=up?10n**BigInt(scale)-BigInt(tail[2]):BigInt(tail[2]);
  if (distance>10n**BigInt(frac.length-7)) return value;
  const coeff=BigInt(left+tail[1])+(up?1n:0n);
  if (coeff===0n) return value;
  return decimal(String(coeff)+'e-'+places)??value;
}

export function digitValue(value:unknown,field:DigitField,allowNoise=false) {
  const raw=typeof value==='string'||typeof value==='number'?String(value).trim():'';
  const exact=field==='radius' && infinite.test(raw)?'0':decimal(raw);
  if (exact===null) return {raw,text:'',digits:'',invalid:true,adjusted:false};
  const text=allowNoise?withoutNoise(exact):exact;
  return {raw,text,digits:text.replace('.',''),invalid:false,adjusted:text!==exact};
}

function measuredValue(row:DigitRow|undefined,field:DigitField) {
  if (!row) return undefined;
  if (field==='thickness') return row.__cooptActualThickness??row.thickness;
  // A stale spherical radius under a versioned surface is not its radius.
  if (row.shape || /^(toric|freeform|coord|grating)/i.test(String(row.surfType??''))) return undefined;
  if (/^plane$/i.test(String(row.surfType??''))) return 0;
  return row.radius;
}
export function readDigitEntry(rows:readonly DigitRow[],ref:DigitRef,allowNoise=false):DigitEntry {
  return {...ref,...digitValue(measuredValue(rows[ref.row],ref.field),ref.field,allowNoise)};
}
export function auditDigitGroup(rows:readonly DigitRow[],group:DigitGroup,allowNoise=false) {
  const entries=group.refs.map(ref=>readDigitEntry(rows,ref,allowNoise));
  const digits=entries.map(v=>v.digits).join('');
  const counts=Array<number>(10).fill(0);
  for (const digit of digits) counts[Number(digit)]++;
  const duplicates=[...allDigits].filter(d=>counts[Number(d)]>1).join('');
  const missing=[...allDigits].filter(d=>!counts[Number(d)]).join('');
  const adjusted=entries.some(c=>c.adjusted);
  const invalid=entries.length===0 || entries.some(v=>v.invalid) ||
    new Set(entries.map(v=>v.row+'/'+v.field)).size!==entries.length;
  const nonPlanar=(group.kind==='stop'||group.kind==='dummy') &&
    (entries[0]?.field!=='radius'||entries[0]?.digits!=='0');
  const pass=!invalid && !nonPlanar && group.kind!=='unpaired' && !duplicates && !missing;
  return {...group,entries,digits,duplicates,missing,adjusted,pass,invalid,nonPlanar};
}

export type DigitReport=ReturnType<typeof auditDigitGroup>;
const ref=(row:number,field:DigitField):DigitRef=>({row,field});
const both=(index:number)=>[ref(index,'radius'),ref(index,'thickness')];
const isStop=(r:DigitRow)=>r.stop===true || r.__commandStop===true || /^stop$/i.test(String(r['object type']??'').trim());
const isSpace=(r:DigitRow)=>/^(air|vacuum|null|stop|empty|sto|1(?:\.0+)?)$/i.test(String(r.material??'').trim())
  || (!String(r.material??'').trim() && !(Number(r.rindex)>1));

// Collect each following gap exactly once. The stop and optional final
// spacer are independent groups and cannot consume the preceding lens gap.
export function prescriptionDigitGroups(rows:readonly DigitRow[]):DigitGroup[] {
  const groups:DigitGroup[]=[];
  for (let i=1;i<rows.length-1;i++) {
    const front=rows[i],back=rows[i+1];
    if (isSpace(front)) {
      const kind=isStop(front)?'stop':i===rows.length-2?'dummy':'unpaired';
      groups.push({kind,refs:both(i)});
    } else if (i+1<rows.length-1 && isSpace(back) && !isStop(front) && !isStop(back) &&
        !/^(mirror|reflect)$/i.test(String(front.material))) {
      groups.push({kind:'lens',refs:[ref(i,'radius'),ref(i+1,'radius'),ref(i,'thickness'),ref(i+1,'thickness')]});
      i++;
    } else {
      groups.push({kind:'unpaired',refs:both(i)});
    }
  }
  return groups;
}

export function auditPrescriptionDigits(rows:readonly DigitRow[],groups=prescriptionDigitGroups(rows),allowNoise=false) {
  const results=groups.map(group=>auditDigitGroup(rows,group,allowNoise));
  const passed=results.filter(r=>r.pass).length;
  return {results,passed,pass:results.length>0 && results.length===passed,adjusted:results.filter(r=>r.adjusted).length};
}
