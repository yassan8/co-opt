// A display of the prescription, never a second evaluator. Only fixed symbols
// and finite numbers may enter the TeX (IDs and comments are model input).
import type {Data} from './SurfaceControls';

const tex=String.raw;
function real(v:number) {
  if(!Number.isFinite(v))throw Error('incomplete number');
  const [s,e]=String(v).split('e');
  return e?tex`${s}\times 10^{${Number(e)}}`:s;
}
function order(v:number) {
  if(!Number.isSafeInteger(v))throw Error('incomplete order');
  return String(v);
}
const conic=(c:string,k:string,r:string)=>tex`\frac{${c}${r}^{2}}{1+\sqrt{1-(1+${k})${c}^{2}${r}^{2}}}`;
const radial=(p:number,s:string)=>p===0?'':p===1?s:tex`${s}^{${order(p)}}`;
const bracket=(s:string)=>tex`\left(${s}\right)`;

export function sagEquations(shape:Data,values=false,sphere=false) {
  const lines:string[]=[];
  const deforms:Data[]=shape.deformations??[];
  if(deforms.length>128||[shape.base,...deforms].some(d=>d?.terms?.length>4096))throw Error('too many terms');
  const literal=(name:string,v:number)=>values?bracket(real(v)):name;
  const locus=(d:Data)=>tex`B_{ij}=N_{i,${order(d.degreeU)}}(u)\,N_{j,${order(d.degreeV)}}(v)\,w_{ij}`;
  const ratio=(z:string)=>tex`\frac{\sum_{i,j} B_{ij}\,${z}}{\sum_{i,j} B_{ij}}`;
  if(shape.kind==='nurbsPatch'){
    return [tex`\mathbf{S}(u,v)=${ratio('\\mathbf P_{ij}')}`,locus(shape),
      tex`\mathbf P_{ij}=(x_{ij},y_{ij},z_{ij}),\quad w_{ij}>0`];
  }
  const b=shape.base;
  const tag=(i:number)=>tex`\Delta z_{${i+1}}`;
  const coeff=(a:number,keys:string,index?:number)=>literal(tex`A${index==null||deforms.length===1&&b.kind!=='toroidalY'?'':`^{(${index+1})}`}_{${keys}}`,a);
  // The index set is the sparse list in the editor, never a filled degree range.
  const addTerms=(terms:Data[],term:(v:Data)=>string)=>terms.length?terms.map(term).join('+'):'0';
  const compact=(terms:Data[])=>!values&&terms.length>3;
  const sumOver=(key:string,i?:number)=>{
    const set=i==null?'I_0':deforms.length>1||b.kind==='toroidalY'?`I_{${i+1}}`:'I';
    const member=key.includes(',')?'('+key+')':key;
    return tex`\sum_{${member}\in ${set}}${coeff(0,key,i)}`;
  };
  const c=literal('c',b.c??0),k=literal('k',b.k??0);
  let base:string;
  switch(b.kind){
    case 'plane':base='0';break;
    case 'conic':base=values&&b.c===0?'0':sphere&&b.k===0?
      tex`\frac{${c}r^2}{1+\sqrt{1-${c}^2 r^2}}`:conic(c,k,'r');break;
    case 'multiZone':{
      base=tex`b_j+f_j(r)`;
      lines.push(tex`f_j(r)=${conic('c_j','k_j','r')}+\sum_{p=1}^6 A_{j,2p} r^{2p}`,
        tex`b_1=0,\quad b_j=b_{j-1}+f_{j-1}(r_j)-f_j(r_j),\quad r_j\le r<r_{j+1}`);
      if(values)for(const [i,z] of b.zones.entries()) {
        const j=i+1;
        const poly=[2,4,6,8,10,12].filter(p=>z['a'+p]!==0).map(p=>'+'+bracket(real(z['a'+p]))+radial(p,'r')).join('');
        lines.push(tex`r_{${j}}=${real(z.innerMm)},\quad f_{${j}}(r)=${conic(bracket(real(z.c)),bracket(real(z.k)),'r')}${poly}`);
      }
      break;
    }
    case 'biconic':{
      const cx=literal('c_x',b.cx),cy=literal('c_y',b.cy),kx=literal('k_x',b.kx),ky=literal('k_y',b.ky);
      base=tex`\frac{${cx}x^2+${cy}y^2}{1+\sqrt{1-(1+${kx})${cx}^2x^2-(1+${ky})${cy}^2y^2}}`;
      break;
    }
    case 'legacyToric':{
      const angle=values?real(b.axisDeg??0)+'^{\\circ}':'\\alpha';
      base=tex`C(c_x,x')+C(c_y,y')`;
      lines.push(tex`C(a,t)=${conic('a',k,'t')}`,
        tex`x'=x\cos\alpha+y\sin\alpha,\quad y'=y\cos\alpha-x\sin\alpha`);
      if(values)lines.push(tex`c_x=${real(b.cx)},\quad c_y=${real(b.cy)},\quad\alpha=${angle}`);
      break;
    }
    case 'toroidalY':{
      const a=literal('a',b.a);
      base=tex`h+\frac{${a}x^2}{v+\sqrt{v^2-${a}^2x^2}}`;
      const profile=compact(b.terms??[])?'+'+sumOver('p')+'y^p':
        (b.terms??[]).map((t:Data)=>'+'+coeff(t.a,order(t.p))+radial(t.p,'y')).join('');
      lines.push(tex`h=${conic(literal('b',b.b),k,'y')}${profile},\quad v=1-${a}h>0`);
      break;
    }
    default:throw Error('unknown surface');
  }
  const sum=deforms.map((_,i)=>tag(i));
  if(base!=='0'||!sum.length)sum.unshift(base);
  lines.unshift('z(x,y)='+sum.join('+'));
  if(b.kind==='multiZone'||(b.kind==='conic'&&(!values||b.c!==0))||deforms.some(d=>!['xy','chebyshev','nurbsHeight'].includes(d.kind))){
    lines.push(tex`r^2=x^2+y^2`+(deforms.some(d=>['q2d','zernikeRMS'].includes(d.kind))?tex`,\quad\theta=\operatorname{atan2}(y,x)`:''));
  }
  for(const [i,d] of deforms.entries()){
    const xyz=d.kind==='nurbsHeight';
    const weight=(a:number,keys:string)=>coeff(a,keys,i);
    const li=(key:string)=>literal((key==='L'?'L':key==='Lx'?'L_x':'L_y')+(deforms.length>1?`^{(${i+1})}`:''),d[key]);
    const uv=(s:string,l:string)=>tex`\left(${s}/${values&&d[l]>0&&!String(d[l]).includes('e')?real(d[l]):li(l)}\right)`;
    const lhs=tag(i)+'=';
    const terms:Data[]=d.terms??[];
    const series=(key:string)=>sumOver(key,i);
    if(xyz){
      const axis=(axis:string,x:string)=>{
        const knots=d[axis.toUpperCase()],lo=knots[0],hi=knots.at(-1);
        const a=literal(x+'_{\\min}',d[x+'min']),b=literal(x+'_{\\max}',d[x+'max']);
        return tex`${axis}=${literal(axis+'_{\\min}',lo)}+\frac{${x}-${a}}{${b}-${a}}(${literal(axis+'_{\\max}',hi)}-${literal(axis+'_{\\min}',lo)})`;
      };
      lines.push(lhs+ratio('h_{ij}'),locus(d),axis('u','x'),axis('v','y'));
    }else if(d.kind==='radial'){
      lines.push(lhs+(compact(terms)?series('p')+'r^p':addTerms(terms,t=>weight(t.a,order(t.p))+radial(t.p,'r'))));
    }else if(d.kind==='xy'||d.kind==='chebyshev'){
      const u=uv('x','Lx'),v=uv('y','Ly');
      if(compact(terms)){
        lines.push(lhs+series('i,j')+(d.kind==='xy'?tex`${u}^{i}${v}^{j}`:tex`T_i${u}T_j${v}`));
        continue;
      }
      // In a single XY term the exponents already identify the monomial.
      // Show its signed coefficient explicitly instead of a second pair of indices.
      const single=d.kind==='xy' && terms.length===1 && deforms.length===1 && b.kind!=='toroidalY';
      lines.push(lhs+addTerms(terms,t=>{
        const a=single?literal('A',t.a):weight(t.a,order(t.i)+','+order(t.j));
        return d.kind==='xy'?a+radial(t.i,u)+radial(t.j,v):tex`${a}T_{${order(t.i)}}${u}T_{${order(t.j)}}${v}`;
      }));
      if(single&&!values)lines.push(tex`A=${real(terms[0].a)}\,\mathrm{mm}`);
    }else{
      const polar=(m:number,sine:boolean)=>m===0?'1':tex`\rho^{${order(m)}}${sine?'\\sin':'\\cos'}(${order(m)}\theta)`;
      if(d.kind==='zernikeRMS'){
        const z=compact(terms)?series('n,m')+tex`Z_n^m(\rho,\theta)`:
          addTerms(terms,t=>tex`${weight(t.a,order(t.n)+','+order(t.m))}Z_{${order(t.n)}}^{${order(t.m)}}(\rho,\theta)`);
        lines.push(lhs+z,
          tex`Z_n^m=\sqrt{(n+1)(2-\delta_{m0})}\,\rho^{|m|}\,P_{(n-|m|)/2}^{(0,|m|)}(2s-1)\,\Phi_m`,
          tex`\Phi_m=\begin{cases}\cos(m\theta)&m\ge0\\\sin(|m|\theta)&m<0\end{cases}`);
      }else if(d.kind==='qcon'){
        const q=compact(terms)?series('n')+'P_n^{(0,4)}(2s-1)':
          bracket(addTerms(terms,t=>tex`${weight(t.a,order(t.n))}P_{${order(t.n)}}^{(0,4)}(2s-1)`));
        lines.push(lhs+'s^2'+q);
      }else if(d.kind==='qbfs'||d.kind==='q2d'){
        const bi=d.kind==='q2d';
        const sum=compact(terms)?(bi?
          series(tex`n,m,\tau`)+tex`F_{m,\tau}Q_n^m(s)`:
          's(1-s)'+series('n')+'Q_n^0(s)'):addTerms(terms,t=>{
          const n=order(t.n),m=d.kind==='qbfs'?0:t.m,sine=t.component==='sin';
          const a=weight(t.a,d.kind==='qbfs'?n:tex`${n},${order(m)},${sine?'\\sin':'\\cos'}`);
          const factor=m===0?'s(1-s)':polar(m,sine);
          return tex`${a}${factor}Q_{${n}}^{${order(m)}}(s)`;
        });
        lines.push(lhs+tex`\frac{${sum}}{\sqrt{1-${c}^2 r^2}}`);
        if(compact(terms)&&bi)lines.push(tex`F_{m,\tau}=\begin{cases}s(1-s)&m=0\\\rho^m\tau(m\theta)&m>0\end{cases},\quad \tau\in\{\sin,\cos\}`);
      }else throw Error('unknown deformation');
      lines.push(tex`\rho=\frac{r}{${li('L')}},\quad s=\rho^2`);
    }
  }
  return lines;
}


export function surveyEquations(check:Data) {
  if(check.kind==='localGeometry') return [
    tex`\alpha=\arccos|n_z|,\qquad R_i=\frac{1}{|\kappa_i|}\quad(i=1,2)`
  ];
  if(check.kind==='thickness') return [
    tex`t(x,y)=z_{\rm back}(x,y)-z_{\rm front}(x,y)`
  ];
  const delta=check.removePiston?tex`(d-\langle d\rangle_w)^2`:tex`d^2`;
  return [tex`d=z-z_{\rm ref}`+(check.extrema?tex`,\quad \mathrm{PV}=d_{\max}-d_{\min}`:''),
    tex`\mathrm{RMS}=\sqrt{\langle ${delta}\rangle_w}`];
}
