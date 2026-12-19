import { solveImageHeightFans, traceTransverseRmsFans } from '../../raytracing/core/ray-tracing.ts';
import { resolveInfiniteObjectInitialZ } from '../../raytracing/generation/gen-ray-cross-infinite.ts';
import type { NativeTransverseRmsRequest as Request, NativeTransverseRmsResponse as Response } from '../../src/shared/contracts/optics';

type Measurement = Omit<Response, 'backend' | 'message'>;
const role = (r: any) => String(r?.['object type'] || r?.objectType || r?.object || '').trim().toLowerCase();

function system(rows: any[]) {
  const image = rows.length - 1;
  if (image < 2 || image >= 64 || role(rows[0]) !== 'object' || role(rows[image]) !== 'image' ||
      !/^(?:inf|infinity)$/i.test(String(rows[0].thickness).trim()) ||
      !/^(?:air|vacuum|1(?:\.0+)?|)$/i.test(String(rows[0].material ?? '').trim())) return;
  const stop = rows.findIndex(r => role(r) === 'stop');
  if (stop < 1 || stop >= image || rows.some((r,i) => !r || (i!==stop && role(r)==='stop') ||
      !/^(spherical|sphere|standard|even asphere|odd asphere)$/i.test(String(r.surfType).trim()) ||
      (r.apertureShape && String(r.apertureShape).toLowerCase() !== 'circular'))) return;
  const radius = Number(rows[1].semidia);
  if (!(radius > 0) || !Number.isFinite(radius)) return;
  const z = rows.slice(1,stop).reduce((sum,r)=>sum+Number(r.thickness),0);
  const launchZ = resolveInfiniteObjectInitialZ(rows, rows[0].objectRenderDistance, {z});
  return {stop, image, launchZ, radius};
}

function transverseHeight(field:any) {
  if (String(field?.position).trim().toLowerCase() !== 'imageheight') return;
  const x = Number(field.__cooptImageHeightTarget?.x ?? field.xHeightAngle ?? field.xHeight ?? field.x ?? field['object x'] ?? 0);
  const y = Number(field.__cooptImageHeightTarget?.y ?? field.yHeightAngle ?? field.yHeight ?? field.y ?? field['object y']);
  if (x===0 && Number.isFinite(y)) return y;
}

// Plot all colours at a single, physically aimed field. The caller picks
// the primary wavelength for a multi-colour plot, or the requested line
// for a monochromatic chart. Keep the original height for the legend.
export function centeredTransverseFields(rows:any[], fields:any[], wavelength:number) {
  if (!(wavelength>0) || !Number.isFinite(wavelength) || !fields.length) return;
  const sys=system(rows);
  if (!sys) return;
  const selected:{index:number;height:number}[]=[];
  for (const [index,row] of fields.entries()) {
    if (String(row?.position).trim().toLowerCase()!=='imageheight') continue;
    const height=transverseHeight(row);
    if (height==null) return;
    selected.push({index,height});
  }
  if (!selected.length) return;
  const heights=Float64Array.from(selected,v=>v.height);
  const solution=solveImageHeightFans(rows,wavelength,heights,sys.stop,sys.launchZ);
  if (!solution) return;
  const out=fields.slice();
  for (const [i,{index,height}] of selected.entries()) {
    const start=solution[3*i], slope=solution[3*i+1], actual=solution[3*i+2];
    if (![start,slope,actual].every(Number.isFinite) || Math.abs(actual-height)>1e-9) return;
    const y=Math.atan(slope)*180/Math.PI;
    out[index]={...fields[index],position:'Angle',xFieldAngle:0,yFieldAngle:y,xHeightAngle:0,yHeightAngle:y,x:0,y,
      __cooptOriginalPosition:'ImageHeight',__cooptEffectivePosition:'Angle',
      __cooptImageHeightTarget:{x:0,y:height},
      __cooptImageHeightSolve:{conjugateType:'infinite',mode:'infinite-angle',solver:'rust-fan',
        solved:{x:0,y},hit:{x:0,y:actual},wavelengthUm:wavelength,imageSurfaceIndex:sys.image}};
  }
  return out;
}

// Share only the same prescription object during one request. The editor
// gives each configuration one row array per batch. Never carry the previous
// trial's indices, sample limits or chief ray into the next glass substitution.
export function centeredTransverseRms(items: Request[], edgeSteps: 12 | 32 = 12): Array<Measurement | undefined> {
  const results = new Array<Measurement | undefined>(items.length);
  const groups = new Map<any[], Map<string, {wavelength:number; count:number; ids:number[]; heights:number[]}>>();
  for (let i=0; i<items.length; ++i) {
    const item = items[i];
    const field: any = item?.objectRows?.[0];
    if (item?.objectRows?.length !== 1) continue;
    const y=transverseHeight(field);
    if (y==null) continue;
    const rows = item.opticalSystemRows;
    const wavelength = Number(item.wavelength);
    const count = item.rayCount ?? 51;
    if (!Array.isArray(rows) || item.surfaceIndex !== rows.length-1 || item.wavelengthMode === 'all' ||
        (item.pattern && item.pattern !== 'cross') ||
        !(wavelength>0) || !Number.isFinite(wavelength) || !Number.isInteger(count) || count<3 || count>1025) continue;
    let byWave = groups.get(rows);
    if (!byWave) groups.set(rows, byWave = new Map());
    const key = wavelength + '/' + count;
    let g = byWave.get(key);
    if (!g) byWave.set(key, g = {wavelength, count, ids:[], heights:[]});
    g.ids.push(i);
    g.heights.push(y);
  }
  for (const [rows, byWave] of groups) {
    const sys = system(rows);
    if (!sys) continue;
    for (const {wavelength, count, ids, heights} of byWave.values()) {
      const buf = traceTransverseRmsFans(rows, wavelength, Float64Array.from(heights), sys.stop, sys.launchZ, sys.radius, count, edgeSteps);
      if (!buf) continue;
      for (let j=0;j<ids.length;++j) {
        const m = buf[4*j], nm = buf[4*j+1], s = buf[4*j+2], ns = buf[4*j+3];
        if (!(m>=0 && s>=0 && Number.isFinite(m+s) && nm>0 && ns>0)) continue;
        const id = ids[j];
        const tag = String(items[id].component ?? '').toLowerCase().trim();
        const component = tag==='meridional' || tag==='sagittal' ? tag : 'total';
        const mean = component === 'meridional' ? m/nm : component === 'sagittal' ? s/ns : (m+s)/(nm+ns);
        results[id] = {wavelength,component,rayCount:count,stopSurface:sys.stop,targetSurface:sys.image,
          meridionalCount:nm,sagittalCount:ns,rmsUm:1000*Math.sqrt(mean)};
      }
    }
  }
  return results;
}
