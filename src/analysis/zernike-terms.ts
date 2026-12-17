// Real, unit-RMS disk polynomials. m < 0 denotes sin(|m|θ), +X is θ=0.
// Noll (1976), JOSA 66, 207, doi:10.1364/JOSA.66.000207.
export type Term = {
  osa:number; noll:number; legacy:number; n:number; m:number;
  polynomial:string; norm:number; radial:number[]; name:string;
};
const superscript=(n:number)=>String(n).replace(/\d/g,d=>'⁰¹²³⁴⁵⁶⁷⁸⁹'[Number(d)]);
const factorial=[1,1,2,6,24,120,720,5040,40320];

function label(n:number,m:number) {
  if (!n) return 'Piston';
  if (n===1) return m<0?'Tilt Y':'Tilt X';
  if (!m) return ['','','Defocus','','Spherical Aberration','','Secondary Spherical','','Tertiary Spherical'][n];
  if (n===2) return 'Astigmatism';
  if (n===3) return (Math.abs(m)===1?'Coma ':'Trefoil ')+(m<0?'Y':'X');
  if (n===4 && Math.abs(m)===2) return 'Secondary Astig';
  return '';
}

function term(n:number,m:number):Term {
  const a=Math.abs(m), base=n*(n+1)/2;
  const osa=base+(m+n)/2;
  const noll=base+a+Number(m===0 || ((base+a)%2===0)!==(m>0));
  // Unprefixed numeric operands in existing projects use -|m| before +|m|.
  const legacy=base+a+Number(m>=0);
  const q=(n+1)*(m===0?1:2),norm=Math.sqrt(q);
  const radial:number[]=[];
  let expression='';
  for(let k=0;k<=(n-a)/2;k++){
    const v=factorial[n-k]/(factorial[k]*factorial[(n+a)/2-k]*factorial[(n-a)/2-k]);
    const e=n-2*k;
    radial.push(k%2?-v:v);
    expression+=(k===0?'':k%2?' − ':' + ')+(v===1 && e?'':String(v))+(e?'ρ'+(e===1?'':superscript(e)):'');
  }
  const r=radial.length>1?'('+expression+')':expression;
  const angular=m?' '+(m<0?'sin':'cos')+'('+(a===1?'':a)+'θ)':'';
  const polynomial=(q===1?'':(Number.isInteger(norm)?String(norm):'√'+q)+' ')+r+angular;
  return {osa,noll,legacy,n,m,norm,radial,polynomial,name:label(n,m)};
}

export const diskTerms:Term[]=Array.from({length:9},(_,n)=>
  Array.from({length:n+1},(_,k)=>term(n,2*k-n))).flat();

export function basis(t:Term,r:number,theta:number) {
  let v=0;
  for (const c of t.radial) v=v*r*r+c;
  const a=Math.abs(t.m);
  return t.norm*v*Math.pow(r,a)*(t.m<0?Math.sin(a*theta):Math.cos(a*theta));
}

export function zernikeOptions(selected:string,translate:(v:string)=>string){
  const opts=[{value:'0',label:'0: '+translate('RMS (Remove P&T)')}];
  for (const t of diskTerms.filter(t=>t.noll<=37).sort((a,b)=>a.noll-b.noll)) {
    const name=t.name?translate(t.name)+' ':'';
    const label='N'+t.noll+' · '+name+'['+t.n+', '+t.m+']';
    if(selected.toUpperCase()==='N'+t.noll)opts.push({value:selected,label});
    else opts.push({value:String(t.legacy),label});
  }
  return opts;
}
