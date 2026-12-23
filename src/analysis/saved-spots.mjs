// The same resolved stop and RMS implementation used by the merit editor.
// A GPU receipt covers the batch. Do not attribute a batch count to each ray fan.
import {selectDesignConfiguration} from './configurations.mjs';
import {prescriptionIdentity, ANALYSIS_API_VERSION} from './saved-design-wavefront.ts';
import {surfaceSpotRequest, readSurfaceSpot} from './surface-spot.mjs';
import {serialize, invokeSurface, readSurfaceAnswer} from './surface-kernel.mjs';

export async function savedSpots(model, conditions, identity, {nativeCall, signal}) {
  const {getRefractiveIndex}=await import('../../raytracing/core/ray-paraxial.ts');
  const configs=new Map();
  const prepared=[];
  for (const c of conditions) {
    signal?.throwIfAborted();
    if (!configs.has(c.configurationId)) {
      const config=selectDesignConfiguration(model,c.configurationId);
      if (config.systemData?.imageSpace==='afocal') throw Error('Spot radius in µm requires a focal image plane.');
      configs.set(c.configurationId,{config,...await prescriptionIdentity(config)});
    }
    const {config,opticalSystemRows:rows,prescriptionSha256}=configs.get(c.configurationId);
    const objectRow=config.object?.[c.field-1];
    if (!objectRow || objectRow.enabled===false) throw Error('Choose an enabled, 1-based saved field.');
    const q=surfaceSpotRequest(rows,{objectRow,wavelength:c.wavelengthNm/1000,
      targetSurfaceIndex:rows.length-1,metric:'rms',pattern:c.pattern,rayCount:c.rayCount,
      ringCount:c.pattern==='annular' ? c.ringCount??10 : undefined},getRefractiveIndex);
    prepared.push({q,model:{...identity,configurationId:config.id,prescriptionSha256},
      conditions:{...c,configurationId:config.id,savedField:objectRow,ringCount:q.ringCount,
        imageSurface:rows.length-1,pupilRadiusMm:q.pupilRadiusMm,stopSurfaceId:q.stopSurfaceId}});
  }
  const results=[],batches=[];
  for (let i=0; i<prepared.length;) {
    signal?.throwIfAborted();
    const fan=prepared[i].q;
    // Group equal pupil rules, bounded by both the host and the device budgets.
    if (!Number.isSafeInteger(fan.rayCount) || fan.rayCount<1 || fan.rayCount>524288 ||
        !Number.isFinite(fan.pupilRadiusMm) || fan.pupilRadiusMm<=0) throw Error('Invalid spot fan or stop radius.');
    const chunk=[];
    while (i<prepared.length && chunk.length<24 && (chunk.length+1)*fan.rayCount<=524288) {
      const {q}=prepared[i];
      if (q.rayCount!==fan.rayCount || q.pattern!==fan.pattern || q.ringCount!==fan.ringCount
          || q.pupilRadiusMm!==fan.pupilRadiusMm) break;
      chunk.push(prepared[i++]);
    }
    const native=nativeCall ? await nativeCall({op:'surface-spots',requests:chunk.map(x=>serialize(x.q))}) : null;
    if (nativeCall && (!Array.isArray(native?.answers) || native.answers.length!==chunk.length))
      throw Error('Incomplete native spot batch.');
    const batch=batches.length;
    if (native) {
      const {answers,...detail}=native;
      batches.push({...detail,firstResult:results.length,count:answers.length});
    }
    for (const [index,{q,conditions,model}] of chunk.entries()) {
      signal?.throwIfAborted();
      const reply=native?readSurfaceAnswer(native.answers[index],native.backend):await invokeSurface(q,signal);
      const {value,backend,result}=readSurfaceSpot(q,'rms',reply);
      results.push({model,conditions:{...conditions,backend},rms:{value,unit:'µm'},
        samples:{valid:result.passed,total:result.pointCount},...(native && {batch})});
    }
  }
  return {apiVersion:ANALYSIS_API_VERSION,results,...(nativeCall && {batches})};
}
