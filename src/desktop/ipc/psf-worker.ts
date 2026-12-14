import { preloadRustRayTracingWasm } from '../../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';
import { webLine } from './wasm-psf';

self.onmessage = async ({ data: { id, job } }) => {
  let ready = false;
  try {
    const rust = await preloadRustRayTracingWasm();
    if (!rust?.psf_detector_hits) throw new Error('PSF worker kernel unavailable');
    ready = true;
    const {psfData, ...frame} = await webLine(job, rust);
    const width = psfData.length;
    if (!width || psfData.some(row=>row.length !== width)) throw new Error('Invalid PSF grid');
    const data = new Float64Array(width*width);
    psfData.forEach((row,i) => data.set(row,i*width));
    self.postMessage({id,frame,width,data}, {transfer:[data.buffer]});
  } catch (e) {
    self.postMessage({id,error:String(e),ready});
  }
};
