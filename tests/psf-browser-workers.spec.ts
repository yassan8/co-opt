import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('PSF wavelength workers and serial WASM agree on the full Cooke pupil', async ({page}) => {
  const model = JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
  await page.goto('./', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(()=>{
    const w=window as any;
    return w.coopt?.version===1 && w.__cooptMainReady && w.getWASMSystem?.()?.isWASMReady;
  });
  const measured = await page.evaluate(async model=>{
    const w=window as any;
    const compute=w.runDesktopNativePsfBatchForPopup;
    const compare=async(mode:string)=>{
      localStorage.setItem('coopt.opticalWorkerMode',mode);
      let frames:any[]=[];
      w.runDesktopNativePsfBatchForPopup=async (input:any)=>{
        frames=await compute(input);
        return frames;
      };
      const reply=await w.coopt.run({model,steps:[
        {op:'command',text:'OPTION PUPIL 32'},{op:'analyze',name:'psf'},
      ]});
      if (!reply.ok) throw Error(reply.error);
      return {frames,spectrum:reply.results.at(-1).data.responses[0].result.spectrum};
    };
    try {
      const a=await compare('off');
      const b=await compare('auto');
      let delta=0;
      for (const [i,frame] of a.frames.entries()) {
        const pixels=frame.psfData;
        const actual=b.frames[i].psfData;
        for (let y=0;y<pixels.length;y++) for (let x=0;x<pixels[y].length;x++) {
          delta=Math.max(delta,Math.abs(pixels[y][x]-actual[y][x]));
        }
      }
      return {delta,serial:a.spectrum,parallel:b.spectrum};
    } finally {
      w.runDesktopNativePsfBatchForPopup=compute;
      localStorage.removeItem('coopt.opticalWorkerMode');
    }
  }, model);
  expect(measured.parallel).toHaveLength(3);
  expect(measured.serial).toHaveLength(3);
  expect(measured.delta).toBeLessThan(2e-6);
  for(const [index, value] of measured.parallel.entries()) {
    const serial=measured.serial[index];
    expect(serial.execution.webWorker).toBeUndefined();
    expect(value.execution.webWorker).toBeGreaterThan(0);
    expect(value.execution.rayonWorkersObserved).toBe(0);
    expect(value.backend).toMatch(/^web-rust-wasm-/);
    expect(value.wavelengthUm).toBe(serial.wavelengthUm);
    expect(value.detectorHits).toBeGreaterThan(0);
    expect(value.detectorHits).toEqual(serial.detectorHits);
    expect(value.metrics.fwhm.average).toBeCloseTo(serial.metrics.fwhm.average,6);
  }
});
