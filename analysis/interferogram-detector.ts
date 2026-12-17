import { Vector3 } from 'three';
import { buildInterferometerTrace } from './interferometer-prescription-trace';
import { coordinate, type ObservationGrid, type PhaseGrid } from './interferogram';

export interface Beam {
  route: Parameters<typeof buildInterferometerTrace>[0];
  diameter: number;
  indices: Record<string, number>;
}
export interface DetectorRequest {
  a: Beam;
  b: Beam;
  size: number;
  wavelengthNm: number;
  angleX: number;
  angleY: number;
  widthMm?: number;
  heightMm?: number;
}
const toleranceMm = 1e-8;
type Seed = {u:number; v:number; x:number; y:number};
const inside = (x:number,y:number,rect:boolean) => (rect ? Math.max(Math.abs(x), Math.abs(y)) : x*x+y*y) <= 1+1e-9;

function pathTracer(beam: Beam, req: DetectorRequest) {
  const trace = buildInterferometerTrace(beam.route,req.wavelengthNm,material => beam.indices[material]);
  const input = trace.surfaces[0], last = trace.surfaces[trace.surfaces.length-1];
  if (trace.surfaces.length < 2 || input.mirror || input.curvatureX || input.curvatureY || last.curvatureX || last.curvatureY)
    throw Error('Use a flat input reference and a planar observation surface.');
  if (trace.surfaces.some(s => s.fields.get('GRX')?.some(v => Number(v) !== 0)))
    throw Error('Only a grating with grooves normal to the local Y axis is supported.');
  const radius = beam.diameter > 0 ? beam.diameter/2 : Infinity;
  const rx = Math.min(input.semix, radius), ry = Math.min(input.semiy, radius);
  if (![rx,ry].every(v => v > 0 && Number.isFinite(v)))
    throw Error('Specify the entrance pupil diameter or a finite input aperture.');
  const direction = new Vector3(Math.tan(req.angleX*Math.PI/180), Math.tan(req.angleY*Math.PI/180), 1)
    .transformDirection(input.frame);
  const allOpen = new Set(trace.surfaces.map(s => s.id)), masks = new Set<number>();
  // A sequential infinite object often shares its vertex with the first lens.
  // Start upstream and include the incident plane-wave eikonal so changing
  // the numerical launch plane has no effect on absolute optical path.
  const offset = Math.max(rx,ry)*2;
  function shoot(u:number, v:number, aim:boolean) {
    const x = rx*u, y = ry*v;
    if (!aim && (!inside(x/input.semix,y/input.semiy,input.rectangular) || !inside(x/radius,y/radius,false))) return null;
    const start = new Vector3(x,y,0).applyMatrix4(input.frame).addScaledVector(direction,-offset);
    const hit = trace.trace(input.id,last.id,start,direction,aim ? allOpen : masks);
    if (!hit) return null;
    const incident = start.sub(input.position).dot(direction)*input.index;
    return {u,v,x:hit.x,y:hit.y,opl:hit.oplMm+incident,grating:hit.gratingPhaseCycles};
  }
  return {input,last,shoot};
}

// Trace an unclipped mesh to locate possible preimages. A triangle only
// seeds the inverse problem. Neither wrapped phases nor intensities are
// interpolated. Retrace each converged ray with all apertures enabled.
function intersectGrid(arm: ReturnType<typeof pathTracer>, size:number, hx:number, hy:number) {
  const {shoot} = arm;
  const mesh = 24;
  const lattice = Array.from({length:mesh+1},(_,j)=>Array.from({length:mesh+1},(_,i)=>
    shoot(coordinate(i,mesh+1,1),coordinate(j,mesh+1,1),true)));
  type Hit = NonNullable<ReturnType<typeof shoot>>;
  const hits = new Array<Hit | null | undefined>(size*size);
  let maxErrorMm = 0, ambiguous = 0;
  const ix = (x:number) => (size-1)*(1+x/hx)/2;
  const iy = (y:number) => (size-1)*(1+y/hy)/2;
  function project(a:Seed|null,b:Seed|null,c:Seed|null) {
    if (!a || !b || !c) return;
    const bx=b.x-a.x, by=b.y-a.y, cx=c.x-a.x, cy=c.y-a.y;
    const det=bx*cy-by*cx;
    if (!Number.isFinite(det) || Math.abs(det)<1e-18) return;
    const left=Math.max(0,Math.ceil(ix(Math.min(a.x,b.x,c.x))-1e-6));
    const right=Math.min(size-1,Math.floor(ix(Math.max(a.x,b.x,c.x))+1e-6));
    const bottom=Math.max(0,Math.ceil(iy(Math.min(a.y,b.y,c.y))-1e-6));
    const top=Math.min(size-1,Math.floor(iy(Math.max(a.y,b.y,c.y))+1e-6));
    for (let j=bottom;j<=top;++j) for (let i=left;i<=right;++i) {
      const index=j*size+i;
      if (hits[index]===null) continue;
      const x=coordinate(i,size,hx), y=coordinate(j,size,hy);
      const l=((x-a.x)*cy-(y-a.y)*cx)/det, m=(bx*(y-a.y)-by*(x-a.x))/det;
      if (Math.min(l,m,1-l-m)<-1e-6) continue;
      let u=a.u+l*(b.u-a.u)+m*(c.u-a.u), v=a.v+l*(b.v-a.v)+m*(c.v-a.v);
      let dux=((b.u-a.u)*cy-(c.u-a.u)*by)/det, duy=((c.u-a.u)*bx-(b.u-a.u)*cx)/det;
      let dvx=((b.v-a.v)*cy-(c.v-a.v)*by)/det, dvy=((c.v-a.v)*bx-(b.v-a.v)*cx)/det;
      for (let iter=0;iter<10;++iter) {
        if (!(Math.abs(u)<1.05 && Math.abs(v)<1.05)) break;
        const trial=shoot(u,v,true);
        if (!trial) break;
        const dx=x-trial.x, dy=y-trial.y, residual=Math.hypot(dx,dy);
        if (residual <= toleranceMm) {
          const hit=shoot(u,v,false);
          if (!hit) break;
          const existing=hits[index];
          if (existing && Math.hypot(u-existing.u,v-existing.v)>1e-5) {
            // A caustic has more than one branch. A two-beam phase is not defined there.
            hits[index]=null;
            ambiguous++;
          } else {
            maxErrorMm=Math.max(maxErrorMm,residual);
            hits[index]=hit;
          }
          break;
        }
        if (iter===2 || iter===5) {
          const eps=1e-5, p=shoot(u+eps,v,true), q=shoot(u,v+eps,true);
          if (!p || !q) break;
          const x1=p.x-trial.x, y1=p.y-trial.y, x2=q.x-trial.x, y2=q.y-trial.y;
          const d=x1*y2-y1*x2;
          if (!Number.isFinite(d) || Math.abs(d)<1e-25) break;
          dux=y2*eps/d; duy=-x2*eps/d; dvx=-y1*eps/d; dvy=x1*eps/d;
        }
        u+=dux*dx+duy*dy;
        v+=dvx*dx+dvy*dy;
      }
    }
  }
  for (let j=0;j<mesh;j++) for (let i=0;i<mesh;i++) {
    const a=lattice[j][i], b=lattice[j][i+1], c=lattice[j+1][i], d=lattice[j+1][i+1];
    project(a,b,c);
    project(c,b,d);
  }
  return {hits,maxErrorMm,ambiguous};
}

export function detectorPhase(req: DetectorRequest): ObservationGrid & {maxErrorMm:number;ambiguous:number} {
  const {size, wavelengthNm} = req;
  if (!Number.isInteger(size) || size<3 || size>513 || !(Number.isFinite(wavelengthNm) && wavelengthNm>0) ||
      !(Math.abs(req.angleX)<90 && Math.abs(req.angleY)<90)) throw Error('Invalid wavelength, input angle or sampling.');
  const a=pathTracer(req.a,req), b=pathTracer(req.b,req);
  const match=(left:typeof a.input,right:typeof b.input) => left.frame.elements.every((v,i)=>
    Math.abs(v-right.frame.elements[i]) <= (i>=12 ? 1e-7 : 1e-10));
  if (!match(a.last,b.last)) throw Error('The two observation planes must have the same origin and axes.');
  if (!match(a.input,b.input) || Math.abs(a.input.index-b.input.index)>1e-10)
    throw Error('Use the same input reference plane and medium for both paths.');
  const halfX = req.widthMm != null ? req.widthMm/2 : Math.min(a.last.semix,b.last.semix);
  const halfY = req.heightMm != null ? req.heightMm/2 : Math.min(a.last.semiy,b.last.semiy);
  if (![halfX,halfY].every(v => Number.isFinite(v) && v>0)) throw Error('Specify a finite width and height for the observation plane.');
  const lhs=intersectGrid(a,size,halfX,halfY), rhs=intersectGrid(b,size,halfX,halfY);
  const waves:PhaseGrid = Array.from({length:size},(_,j)=>Array.from({length:size},(_,i)=>{
    const p=lhs.hits[j*size+i], q=rhs.hits[j*size+i];
    if (!p || !q) return null;
    return (p.opl-q.opl)/(wavelengthNm*1e-6) + (p.grating-q.grating);
  }));
  return {waves,halfX,halfY,unit:'mm',maxErrorMm:Math.max(lhs.maxErrorMm,rhs.maxErrorMm),ambiguous:lhs.ambiguous+rhs.ambiguous};
}
