/** Small dense complex matrices for Fourier-modal scattering. Interleaved Float64, no dependencies. */
export type Complex = [number, number];
export const cadd = (a: Complex, b: Complex): Complex => [a[0] + b[0], a[1] + b[1]];
export const cmul = (a: Complex, b: Complex): Complex => [a[0]*b[0]-a[1]*b[1], a[0]*b[1]+a[1]*b[0]];
export const cdiv = (a: Complex, b: Complex): Complex => { const d=b[0]**2+b[1]**2; return [(a[0]*b[0]+a[1]*b[1])/d,(a[1]*b[0]-a[0]*b[1])/d]; };
export const csqrt = (a: Complex): Complex => { const r=Math.hypot(...a); return [Math.sqrt(Math.max(0,(r+a[0])/2)),Math.sign(a[1] || 1)*Math.sqrt(Math.max(0,(r-a[0])/2))]; };
export class Matrix {
  readonly d: Float64Array;
  constructor(readonly n: number) { this.d=new Float64Array(2*n*n); }
  get(i:number,j:number):Complex { const k=2*(i*this.n+j); return [this.d[k],this.d[k+1]]; }
  set(i:number,j:number,v:Complex) { const k=2*(i*this.n+j); this.d[k]=v[0];this.d[k+1]=v[1]; }
  static eye(n:number) { const a=new Matrix(n);for(let i=0;i<n;i++)a.set(i,i,[1,0]);return a; }
  add(b:Matrix, factor=1) { const c=new Matrix(this.n);for(let k=0;k<c.d.length;k++)c.d[k]=this.d[k]+factor*b.d[k];return c; }
  scale(f:number) { const c=new Matrix(this.n);for(let k=0;k<c.d.length;k++)c.d[k]=f*this.d[k];return c; }
  mul(b:Matrix) {
    const n=this.n,c=new Matrix(n),a=this.d,bd=b.d,cd=c.d;
    for(let i=0;i<n;i++)for(let k=0;k<n;k++){
      const p=2*(i*n+k),ar=a[p],ai=a[p+1];if(ar===0&&ai===0)continue;
      for(let j=0;j<n;j++){const q=2*(k*n+j),r=2*(i*n+j);cd[r]+=ar*bd[q]-ai*bd[q+1];cd[r+1]+=ar*bd[q+1]+ai*bd[q];}
    }return c;
  }
  /** Partial-pivot Gauss-Jordan solve with all right-hand sides. Never regularize a singular system. */
  solve(b:Matrix) {
    const n=this.n,a=new Matrix(n),x=new Matrix(n);a.d.set(this.d);x.d.set(b.d);
    for(let k=0;k<n;k++){
      let p=k,best=0;for(let i=k;i<n;i++){const v=Math.hypot(...a.get(i,k));if(v>best){best=v;p=i;}}
      if(!(best>1e-14))throw new Error('RCWA singular boundary system (cutoff or ill-conditioned geometry).');
      if(p!==k)for(let j=0;j<n;j++)for(const m of [a,x]){const v=m.get(k,j);m.set(k,j,m.get(p,j));m.set(p,j,v);}
      const pivot=a.get(k,k);for(let j=0;j<n;j++){a.set(k,j,cdiv(a.get(k,j),pivot));x.set(k,j,cdiv(x.get(k,j),pivot));}
      for(let i=0;i<n;i++)if(i!==k){const f=a.get(i,k);for(let j=0;j<n;j++)for(const m of [a,x]){const v=cmul(f,m.get(k,j)),o=m.get(i,j);m.set(i,j,[o[0]-v[0],o[1]-v[1]]);}}
    }
    if(x.d.some(v=>!Number.isFinite(v)))throw new Error('RCWA non-finite boundary solution.');return x;
  }
  norm() { let v=0;for(let i=0;i<this.n;i++){let s=0;for(let j=0;j<this.n;j++)s+=Math.hypot(...this.get(i,j));v=Math.max(v,s);}return v; }
}
export interface Scattering { r:Matrix; t:Matrix; rp:Matrix; tp:Matrix; }
export function cascade(a:Scattering,b:Scattering):Scattering {
  const eye=Matrix.eye(a.r.n);
  const x=eye.add(a.rp.mul(b.r),-1).solve(a.t);
  const y=eye.add(b.r.mul(a.rp),-1).solve(b.tp);
  return {r:a.r.add(a.tp.mul(b.r).mul(x)),t:b.t.mul(x),rp:b.rp.add(b.t.mul(a.rp).mul(y)),tp:a.tp.mul(y)};
}
export function interfaceScattering(left:Complex[],right:Complex[]):Scattering {
  const n=left.length,r=new Matrix(n),t=new Matrix(n),rp=new Matrix(n),tp=new Matrix(n);
  for(let i=0;i<n;i++){
    const sum=cadd(left[i],right[i]),diff:Complex=[left[i][0]-right[i][0],left[i][1]-right[i][1]];
    r.set(i,i,cdiv(diff,sum));rp.set(i,i,cdiv([-diff[0],-diff[1]],sum));
    t.set(i,i,cdiv([2*left[i][0],2*left[i][1]],sum));tp.set(i,i,cdiv([2*right[i][0],2*right[i][1]],sum));
  }return {r,t,rp,tp};
}
/** exp(i k0 dz [0 A; B 0]), short slab -> S, then stable Redheffer doubling.
 * No growing evanescent transfer matrix is ever multiplied across the full stack.
 */
export function layerScattering(a:Matrix,b:Matrix,k0dz:number):Scattering {
  const n=a.n,g=new Matrix(2*n);
  for(let i=0;i<n;i++)for(let j=0;j<n;j++)for(const [v,row,col] of [[a.get(i,j),i,j+n],[b.get(i,j),i+n,j]] as [Complex,number,number][]){g.set(row,col,[-v[1]*k0dz,v[0]*k0dz]);}
  const splits=Math.max(0,Math.ceil(Math.log2(Math.max(1,g.norm()/0.25))));
  const h=g.scale(2**-splits);let term=Matrix.eye(2*n),e=term;
  for(let k=1;k<=20;k++){term=term.mul(h).scale(1/k);e=e.add(term);if(term.norm()<2e-16)break;}
  const q11=new Matrix(n),q12=new Matrix(n),q21=new Matrix(n),q22=new Matrix(n);
  for(let i=0;i<n;i++)for(let j=0;j<n;j++){
    const aa=e.get(i,j),bb=e.get(i,j+n),cc=e.get(i+n,j),dd=e.get(i+n,j+n);
    const combine=(sa:number,sb:number,sc:number,sd:number):Complex=>[(sa*aa[0]+sb*bb[0]+sc*cc[0]+sd*dd[0])/2,(sa*aa[1]+sb*bb[1]+sc*cc[1]+sd*dd[1])/2];
    q11.set(i,j,combine(1,1,1,1));q12.set(i,j,combine(1,-1,1,-1));q21.set(i,j,combine(1,1,-1,-1));q22.set(i,j,combine(1,-1,-1,1));
  }
  const inv=q22.solve(Matrix.eye(n)),r=inv.mul(q21).scale(-1);
  let s={r,tp:inv,t:q11.add(q12.mul(r)),rp:q12.mul(inv)};
  for(let i=0;i<splits;i++)s=cascade(s,s);return s;
}
