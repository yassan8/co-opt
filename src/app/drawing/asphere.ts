// Prescription parameters come from the same normalized shape as the SAG
// request. The sag table itself is a subset of the Rust section, never a
// separate numerical implementation of the equation.
import type {Text} from './model';

type Term = {symbol:'A'|'B'; order:number; value:number};
type Zone = {innerMm:number; c:number; k:number; [key:string]:unknown};
type Deformation = {kind:string; L?:number; terms?:{a:number;p?:number;n?:number}[]};
type Shape = {kind:string; base?:{kind:string;c?:number;k?:number;zones?:Zone[]}; deformations?:Deformation[]};
export type Asphere = {
  c:number; k:number; terms:Term[]; normalization?:number;
  zone?:number; heights:number[];
};

export function asphereDefinitions(shape:Shape, clear:number, half:number):Asphere[] {
  const b=shape.base;
  if(shape.kind!=='graph'||!b||!['conic','plane','multiZone'].includes(b.kind))return [];
  const terms:Term[]=[];
  let normalization:number|undefined;
  for(const d of shape.deformations??[]){
    if(!d.terms)return [];
    if(!d.terms.some(term=>term.a!==0))continue;
    if(d.kind==='qcon'){
      if(!d.L || (normalization!==undefined && d.L!==normalization)) return [];
      normalization=d.L;
    }else if(d.kind!=='radial')return [];
    for(const term of d.terms){
      const order=d.kind==='radial'?term.p:term.n;
      if(order===undefined)return [];
      if(term.a!==0)terms.push({symbol:d.kind==='radial'?'A':'B',order,value:term.a});
    }
  }
  const multi=b.kind==='multiZone';
  const zones:Zone[]=multi?b.zones??[]:[{innerMm:0,c:b.c??0,k:b.k??0}];
  return zones.flatMap((z,i)=>{
    const lo=z.innerMm, hi=Math.min(half,zones[i+1]?.innerMm??half);
    if(lo>=hi)return [];
    const coefficients=terms.slice();
    if(multi)for(let p=2;p<=12;p+=2){
      const a=Number(z['a'+p]);
      if(a)coefficients.push({symbol:'A',order:p,value:a});
    }
    coefficients.sort((a,b)=>a.symbol.localeCompare(b.symbol)||a.order-b.order);
    // A series with multiple components of the same power must not print
    // two different assignments to the same A_p or B_n.
    const merged:Term[]=[];
    for(const term of coefficients){
      const prior=merged[merged.length-1];
      if(prior && prior.symbol===term.symbol && prior.order===term.order) prior.value+=term.value;
      else merged.push({...term});
    }
    const heights=new Set([lo,hi]);
    for(let j=1;j<10;j++)heights.add(lo+(hi-lo)*(j/10));
    if(clear>lo&&clear<hi)heights.add(clear);
    return [{c:z.c,k:z.k,normalization,terms:merged,zone:multi?i+1:undefined,
      heights:[...heights].sort((a,b)=>a-b)}];
  });
}

export function faceType(def:Asphere,t:Text){
  if(def.zone)return t('マルチゾーン非球面','Multi-zone');
  if(def.terms.length)return t('非球面','Asphere');
  if(!def.c)return t('平面','Plane');
  if(def.k===-1)return t('放物面','Paraboloid');
  if(def.k< -1)return t('双曲面','Hyperboloid');
  if(def.k!==0)return t('楕円面','Ellipsoid');
  return t('球面','Sphere');
}

export function signed(x:number){
  if(!Number.isFinite(x))return '∞';
  return (x>0?'+':'')+String(x).replace('e','E');
}
