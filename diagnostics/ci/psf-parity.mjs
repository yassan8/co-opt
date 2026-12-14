// The offline browser has executed these same popup requests separately.
// The verification-only scheme exposes just those numbered public fixtures.
let index=0;
async function readReference(){
  const origin=location.protocol==='tauri:'?'cooptref://localhost':
    location.protocol+'//cooptref.localhost';
  const response=await fetch(origin+'/'+(index++),{cache:'no-store'});
  if(!response.ok)throw Error('Missing Web PSF reference');
  const {pixels,width,...frame}=await response.json();
  const str=atob(pixels);
  const bytes=new Uint8Array(str.length);
  for(let i=0;i<bytes.length;i++) bytes[i]=str.charCodeAt(i);
  if(bytes.length!==width*width*8)throw Error('Invalid reference length');
  const grid=new Float64Array(bytes.buffer);
  frame.psfData=Array.from({length:width},(_,y)=>grid.subarray(y*width,(y+1)*width));
  return frame;
}

// Compare the unquantized spectral intensities, before the colour transform.
export async function verifyDesktopPsf(run, model, name='psf', options=[], strict=true) {
  const compute=window.runDesktopNativePsfBatchForPopup;
  if (typeof compute!=='function') throw new Error('Missing spectral PSF adapter');
  const checks=[];
  const delta = (a,b) => Number.isFinite(a) && Number.isFinite(b) ? Math.abs(a-b) : Infinity;
  function compare(frame,ref,line) {
    const w=frame.psfData.length;
    const workers=frame.execution?.rayonWorkersObserved;
    const match=frame.conditions?.wavelengthUm===line.wavelength &&
      ref.conditions?.wavelengthUm===line.wavelength &&
      frame.execution?.opd==='native-rust-opd-grid' && frame.execution?.detector==='native-rust-detector' &&
      frame.backend.startsWith('native-rust-') && ref.backend.startsWith('web-rust-wasm-') &&
      !ref.execution?.rayonWorkersObserved && frame.method===ref.method &&
      (frame.execution.batchSize===1 ? workers===0 : workers>=1 && workers<=frame.execution.batchSize) &&
      w>0 && w===ref.psfData.length && frame.detectorHits>0 && frame.detectorHits===ref.detectorHits &&
      frame.conditions.hitCount===ref.conditions.hitCount;
    let maxPixel=0;
    for (let y=0;y<w;y++) for (let x=0;x<w;x++) {
      maxPixel=Math.max(maxPixel,delta(frame.psfData[y][x],ref.psfData[y]?.[x]));
    }
    const value={
      method:frame.method, backend:frame.backend, accelerator:frame.execution?.accelerator, workers, match, samples:w*w, maxPixel,
      transfer:frame.execution?.transfer,
      wavelengthUm:line.wavelength, hits:frame.detectorHits, refHits:ref.detectorHits,
      opdRmsUm:delta(frame.opdRmsUm,ref.opdRmsUm),
      pitchUm:delta(frame.pixelSizeUm,ref.pixelSizeUm),
      strehl:delta(frame.metrics.strehlRatio,ref.metrics.strehlRatio),
      widthUm:Math.max(...['x','y','average'].map(k=>delta(frame.metrics.fwhm[k],ref.metrics.fwhm[k]))),
    };
    // Absolute tolerances for normalized intensity and Strehl. All length
    // errors are in micrometres. No tolerance for a missing detector hit.
    const pass=match && maxPixel<=2e-6 && value.opdRmsUm<=1e-5 && value.pitchUm<=1e-8 &&
      value.strehl<=1e-8 && value.widthUm<=1e-5;
    if (strict && !pass) throw new Error('PSF parity failed '+JSON.stringify(value));
    return {...value,pass};
  }
  let batchError;
  window.runDesktopNativePsfBatchForPopup=async input=>{
    const first = index;
    try {
      if (name === 'multi-field-psf') {
        // Reject a pair of matching default grids. This comparison uses
        // Cooke Triplet Start with a 5×5 image-height grid.
        const field = checks.length / 3;
        const x = (field % 5 - 2) * 21.633 / 2;
        const y = (2 - Math.floor(field / 5)) * 21.633 / 2;
        if (input.field.position !== 'ImageHeight' || input.field.xHeightAngle !== x ||
            input.field.yHeightAngle !== y || input.lines.length !== 3) {
          throw Error('Expected image height ('+x+', '+y+') mm for field '+field);
        }
      }
      const frames=await compute(input);
      const portable=await Promise.all(input.lines.map(()=>readReference()));
      if (!frames || frames.length!==input.lines.length || portable.length!==frames.length) {
        throw new Error('Incomplete PSF comparison');
      }
      if (name === 'multi-field-psf' && portable.some(p =>
          p.field?.position !== input.field.position || p.field.x !== input.field.xHeightAngle ||
          p.field.y !== input.field.yHeightAngle)) throw Error('Web and Desktop field coordinates differ');
      checks.push(...frames.map((f,i)=>compare(f,portable[i],input.lines[i])));
      return frames;
    } catch (error) {
      // A popup may translate a rejected promise to an error response.
      // Preserve the first failing field and cause for the verification log.
      batchError ??= new Error(name+' at frame '+first+' '+JSON.stringify(input.field ?? {}).slice(0,300)+
        ' '+String(error).slice(0,1200));
      throw batchError;
    }
  };
  try {
    const data=await run(model,[{op:'command',text:'OPTION PUPIL 32'},{op:'analyze',name,options}]);
    if (batchError) throw batchError;
    const failure = data.responses.find(r=>r.command.endsWith('-error'));
    if (!checks.length || failure) {
      throw new Error('No complete spectral PSF comparison '+name+' at frame '+index+
        ' '+JSON.stringify(failure ?? data.execution ?? {}).slice(0,800));
    }
    if (name==='psf' && (checks.length!==3 || !checks.some(c=>c.workers>0))) {
      throw new Error('Expected three spectral PSFs and Native Rust Rayon execution');
    }
    const accelerators = new Set(checks.map(c=>c.accelerator).filter(Boolean));
    if (data.execution?.cuda !== (accelerators.size>0) ||
        data.execution?.cubecl !== accelerators.has('cubecl-cuda') ||
        [...accelerators].some(gpu=>!data.execution.steps.some(s=>s.stage==='PSF' && s.accelerator===gpu))) {
      throw new Error('PSF panel differs from returned GPU results '+JSON.stringify(data.execution));
    }
    return checks;
  } finally {
    window.runDesktopNativePsfBatchForPopup=compute;
  }
}
