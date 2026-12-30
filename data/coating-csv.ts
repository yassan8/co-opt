import {parseValueRows} from './discrete-table';

export const coatingHeader=['layer','n','k','d_nm','variable','min_nm','max_nm','dispersion_nm_n_k'];

export function coatingRows(layers:Record<string,any>[]) {
  return [coatingHeader,...layers.map(l=>[l.name??'',l.n,l.k??0,l.thicknessNm,l.variable?1:0,
    l.minNm??0,l.maxNm??5000,JSON.stringify(l.dispersion??[])])];
}

// Only the stack is imported. The substrate and incident material still
// belong to the selected surface. Do not partially apply malformed rows.
export function parseCoatingCsv(text:string) {
  const [header,...rows]=parseValueRows(text);
  if(!header||header.length<4||header.some((v,i)=>v!==coatingHeader[i])||rows.length<1||rows.length>128)
    throw Error('1–128 層 / layers · '+coatingHeader.join(','));
  const valid=(n:number,k:number)=>n>0&&n<=1000&&k>=0&&k<=1000;
  return rows.map((row,i)=>{
    const bad=(col:string):never=>{throw Error('CSV · '+(i+2)+' · '+col);};
    if(row.length!==header.length)bad('列数 / column count');
    const read=(j:number,fallback=0)=>{
      const v=row[j];
      if(!v&&j>=4)return fallback;
      if(!v||!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(v)||!Number.isFinite(+v))bad(coatingHeader[j]);
      return Number(v);
    };
    const n=read(1),k=read(2),thicknessNm=read(3),v=read(4),minNm=read(5),maxNm=read(6,5000);
    if(!valid(n,k))bad('n, k');
    if(v!==0&&v!==1)bad('V = 0 / 1');
    if(!(thicknessNm>=0&&thicknessNm<=1e7))bad('d_nm');
    if(minNm<0||maxNm<minNm||maxNm>1e7||v&&(thicknessNm<minNm||thicknessNm>maxNm||minNm===maxNm))
      bad('min_nm ≤ d_nm ≤ max_nm');
    let table:unknown;
    try{table=JSON.parse(row[7]||'[]');}catch{bad('dispersion_nm_n_k');}
    if(!Array.isArray(table)||table.length>4096)return bad('dispersion_nm_n_k');
    let last=0;
    for(const p of table){
      if(!Array.isArray(p)||p.length!==3||!p.every(Number.isFinite)||p[0]<=last||!valid(p[1],p[2]))
        return bad('dispersion_nm_n_k');
      last=p[0];
    }
    const name=row[0].replace(/^'(?=[=+@-])/,'');
    return {name,n,k,thicknessNm,variable:!!v,minNm,maxNm,...(table.length?{dispersion:table as number[][]}:{})};
  });
}
