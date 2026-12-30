import {defaultRule,usesSurfaceTrace,isStopRow,stopRadius} from './surface-contract.mjs';
import {lensApertureShape} from '../../data/lens-aperture.ts';
import {resolveSequentialRequest} from './surface-model.mjs';
import {invokeSurfaceSync} from './surface-kernel.mjs';

// Preserve the same stop, chief reference and clipping convention after
// changing the type of a surface. Unversioned data outside this subset
// continues through its original evaluator (e.g. finite conjugates, tilted
// frames, auxiliary apertures, curved detectors and angles without a saved aiming rule).
export function usesSurfaceSpot(rows,fields) {
  if (!Array.isArray(rows)) return false;
  if (rows.some(usesSurfaceTrace)) return true;
  const aimAtStop=rows.some(r=>r && isStopRow(r) && r.rayAiming==='stop');
  const supported=f=>/^imageheight$/i.test(String(f?.position??'').trim())
    || (aimAtStop && /^(angle|fieldangle)$/i.test(String(f?.position??'').trim()));
  if (rows.length<3 || !Array.isArray(fields) || !fields.length ||
      !fields.every(supported) ||
      !/^(inf(inity)?|∞)$/i.test(String(rows[0]?.thickness).trim())) return false;
  const detector=rows.at(-1);
  if (!/^image$/i.test(detector?.['object type']) ||
      !/^(spherical|standard|plane)$/i.test(detector?.surfType) ||
      !(Number(detector.radius)===0 || /^(inf(inity)?|∞)$/i.test(String(detector.radius)))) return false;
  const stops=rows.filter(isStopRow);
  if (stops.length!==1 || !(Number(stopRadius(stops[0]))>0) ||
      !Number.isFinite(Number(stopRadius(stops[0])))) return false;
  return rows.every((r,i)=>r && /^(spherical|standard|plane|toric|aspheric (even|odd)|qcon)$/i.test(r.surfType)
    && (i===0 || i===rows.length-1 || /^(|stop|surface)$/i.test(r['object type']??''))
    && !r.pose && !r.opticalRole && !r.__commandStop && !r.range
    && /^(|refract|transmit|transmission)$/i.test(r.interaction??'') && !/^mirror$/i.test(r.material)
    && !['X','Y','Z'].some(axis=>['tilt','decenter'].some(k=>Number(r[k+axis]??r.parameters?.[k+axis])))
    && lensApertureShape(r)==='circular' && !(Number(r.aperture??r.Aperture)>0)
    && (i===0 || i===rows.length-1 || Number(r.__cooptActualSemidia??r.semidia)>0)
    && (i===0 || Number.isFinite(Number(r.__cooptActualThickness??r.thickness))));
}

// ANNULAR and RECT are specific, equally weighted patterns about the stop.
// They must remain independent of the quadrature set in Settings.
export function surfaceSpotRequest(rows,conditions,getIndex) {
  const {objectRow,wavelength,pattern,ringCount,rayCount,targetSurfaceIndex}=conditions;
  if (!Number.isInteger(targetSurfaceIndex)||targetSurfaceIndex<1||targetSurfaceIndex>=rows.length)
    throw new Error('Invalid spot target surface');
  const q={version:1,op:'spotRequirement',pupilRule:{...defaultRule,domain:'stop'},
    wavelengthNm:wavelength*1000,pattern,ringCount,rayCount};
  if (conditions.variables?.length) {
    q.gradient={mode:'adRequired',variables:conditions.variables};
    if (conditions.variables.length<=16 && conditions.metric!=='diameter') q.rayNormal=true;
  }
  if (targetSurfaceIndex<rows.length-1) q.targetFace=targetSurfaceIndex-1;
  return resolveSequentialRequest({config:{object:[objectRow]},rows},q,getIndex);
}

export function evaluateSurfaceSpot(rows,conditions,getIndex,kernel) {
  const q=surfaceSpotRequest(rows,conditions,getIndex);
  return surfaceSpotResult(q,conditions.metric,kernel);
}

export function surfaceSpotResult(q,metric,kernel) {
  return readSurfaceSpot(q,metric,invokeSurfaceSync(q,kernel));
}

export function readSurfaceSpot(q,metric,{result,backend}) {
  const value=metric==='diameter'?result.diameterUm:result.spotRmsUm;
  if (!(result.passed>0) || !Number.isFinite(value)) throw new Error('Invalid surface spot result');
  const row=result.rows?.find(r=>r.id==='spotRmsUm');
  const gradient=q.gradient?.variables?.length && result.passed>=2 && !row?.issue &&
    row?.derivatives?.length===q.gradient.variables.length && row.derivatives.every(Number.isFinite)
    ? row.derivatives : null;
  const n=gradient?.length;
  const normal=n && Array.isArray(result.rayNormal) && result.rayNormal.length===n*(n+1)/2 &&
    result.rayNormal.every(Number.isFinite) ? result.rayNormal : null;
  return {value,backend,result,gradient,normal};
}

// Keep the Web Worker and native Rayon replies in exactly the same order.
export function packSurfaceSpot(job,{value,gradient,result,normal}) {
  if (job.surfaceRequest.gradient && !gradient) throw new Error('Missing surface derivative');
  return job.includeCounts
    ? Float64Array.of(value,result.pointCount,result.passed,result.blocked)
    : Float64Array.of(value,...(gradient??[]),...(normal??[]));
}
