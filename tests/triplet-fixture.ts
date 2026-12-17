import {type Page} from '@playwright/test';
import {readFileSync} from 'node:fs';

export function testTriplet(data:any){
  const config=data.configurations.configurations[0];
  data.object=[0,6,12].map((yHeightAngle,i)=>({id:i+1,enabled:true,position:'Angle',xHeightAngle:0,yHeightAngle}));
  config.object=data.object;config.fieldSets[0].rows=data.object;
  const prescription=[['INF','INF',15],[22.748,5.639,9],[-84.25,5.17,9],[-24.01,3.5,8],[31.07,2.17,8],['INF',2.6,4.15],[54.78,5.15,8],[-21.02,38.77,8],['INF',0,21.633]];
  config.opticalSubsystems[0].rows.forEach((r:any,i:number)=>{
    [r.radius,r.thickness,r.semidia]=prescription[i];
    delete r.configurationLensValues;delete r.lensCellControls;
  });
  data.systemRequirements=[];
  return data;
}

export async function prepare(page:Page, configure?:(model:any)=>void){
  page.on('dialog',d=>d.accept());
  await page.goto('./',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.getWASMSystem?.()?.isWASMReady && typeof window.__loadAllDataObjectIntoApp==='function');
  const project=testTriplet(JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8')));
  configure?.(project);
  await page.evaluate(data=>window.__loadAllDataObjectIntoApp(data,{filename:'test-triplet.json'}),project);
}
