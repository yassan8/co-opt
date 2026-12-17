import {test,expect} from '@playwright/test';
import {prepare} from './triplet-fixture';
test.use({locale:'ja-JP'});

test('geometric and diffraction MTF use the selected model in both windows',async({page},info)=>{
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await prepare(page);
  const results=await page.evaluate(async()=>{
    const steps:any[]=[{op:'command',text:'OPTION PUPIL 32'}];
    for (const method of ['hopkins-tcc','geometric']) for (const name of ['mtf','field-mtf']){
      steps.push({op:'analyze',name,options:[{target:{css:'#analysis-mtf-method'},value:method}]});
    }
    const reply=await (window as any).coopt.run({steps});
    if(!reply.ok)throw new Error(JSON.stringify(reply.error));
    return reply.results.slice(1).map(({data}:any)=>data.responses[0].result);
  });
  expect(errors).toEqual([]);
  const [dif,fieldDif,geo,fieldGeo]=results;
  await info.attach('mtf-series.json',{body:JSON.stringify(results),contentType:'application/json'});
  for (const [single,field,method] of [[dif,fieldDif,'diffraction'],[geo,fieldGeo,'geometric']]) {
    expect(single.method).toBe(method);
    expect(field.method).toBe(method);
    expect(field.frequencies).toEqual([10,30,60]);
    expect(field.points).toHaveLength(21);
    expect(single.spectrum).toHaveLength(3);
    expect(single.points[0].field).toEqual([0,0]);
    expect(field.xAxis[0]).toBeCloseTo(0,10);
    expect(field.xAxis.at(-1)).toBeCloseTo(12,10);
    for(const p of [...single.points,...field.points]) {
      expect(p.method).toBe(method);
      expect(p.lines).toHaveLength(3);
      for(const key of ['tangential','sagittal']) expect(p[key].every((v:number)=>v>=0 && v<=1)).toBeTruthy();
    }
    for(const axis of ['tangential','sagittal']) {
      expect(single.points[0][axis][0]).toBeCloseTo(1,10);
      for(const [i,f] of field.frequencies.entries()) {
        expect(single.points[0][axis][single.frequencies.indexOf(f)]).toBeCloseTo(field.points[0][axis][i],9);
      }
    }
    console.log(method,'on-axis',field.points[0].tangential,'edge',field.points.at(-1).tangential);
  }
  expect(Math.abs(dif.points[0].tangential[2]-geo.points[0].tangential[2])).toBeGreaterThan(1e-5);
  // Lateral color must not vanish by averaging mono MTF magnitudes instead of complex OTFs.
  const p=fieldGeo.points.at(-1);
  const monochromatic=p.lines.map((line:any)=>line.mtf[0][2]);
  expect(p.tangential[2]).toBeLessThan(monochromatic.reduce((a:number,b:number)=>a+b,0)/3-1e-6);
});
