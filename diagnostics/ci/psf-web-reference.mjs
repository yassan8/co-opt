// The comparison browser uses the same local build and vendor files as
// CLI verification. Never load a WASM reference inside the desktop under test.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { withOfflinePage } from '../../tools/local/workspace.mjs';

export async function prepareWebPsfReferences(dir, triplet, singlet, full) {
  const stopped=structuredClone(singlet);
  const config=stopped.configurations.configurations[0];
  config.systemData.entrancePupilDiameterMm=2;
  stopped.systemData.entrancePupilDiameterMm=2;
  config.opticalSubsystems[0].rows[1].__commandStopSemidia=1;
  const runs=[[triplet,'psf'],[stopped,'psf']];
  if(full) runs.push([triplet,'multi-field-psf']);
  const n=await withOfflinePage(async page=>{
    let index=0;
    await page.exposeFunction('__cooptReference',frame=>{
      if(!frame.backend?.startsWith('web-rust-wasm-') || index>=81 ||
          Buffer.from(frame.pixels,'base64').byteLength!==8*frame.width**2) throw Error('Missing Web PSF');
      writeFileSync(resolve(dir,'psf-'+(index++)+'.json'), JSON.stringify(frame));
    });
    await page.evaluate(async cases=>{
      const compute=window.runDesktopNativePsfBatchForPopup;
      if(!compute) throw Error('Missing Web spectrum adapter');
      window.runDesktopNativePsfBatchForPopup=async input=>{
        const frames=await compute(input);
        if(!frames || frames.length!==input.lines.length)throw Error('Incomplete Web spectrum');
        for(const {psfData,...frame} of frames) {
          const width=psfData.length;
          const values=new Float64Array(width*width);
          psfData.forEach((row,y)=>values.set(row,y*width));
          const bytes=new Uint8Array(values.buffer);
          let text='';
          for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));
          const {position, xHeightAngle:x, yHeightAngle:y}=input.field;
          await window.__cooptReference({...frame,field:{position,x,y},width,pixels:btoa(text)});
        }
        return frames;
      };
      for(const [model,name] of cases){
        const reply=await window.coopt.run({model,timeoutMs:150000,steps:[
          {op:'command',text:'OPTION PUPIL 32'},{op:'analyze',name}
        ]});
        if(!reply.ok)throw Error('Web PSF comparison: '+reply.error);
        const proof=reply.results.at(-1).data.execution;
        if(!proof?.rustWasm || proof.nativeRust)throw Error('Reference did not use Web WASM');
      }
    },runs);
    return index;
  }, full?420000:180000);
  if(n!==(full?81:6))throw Error('Expected complete Web PSF references, got '+n);
  return stopped;
}
