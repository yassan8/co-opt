import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { catalogMaterialName, findSimilarGlassesByNdVd, glassReference, nearbyGlasses } from '../data/glass';
import { editConfigurationLensValue, lensValueScope } from '../data/configuration-lens-values';
import { numericAbbe } from '../data/lens-medium';
import { scanInputSignature, surfaceIdentity } from '../data/optical-subsystems';
import { getRefractiveIndex } from '../raytracing/core/ray-paraxial';
import type { SystemConfiguration } from '../data/table-configuration';

function setup() {
  const project:SystemConfiguration = JSON.parse(readFileSync('Examples/Double Gauss F2 Reference Start.json','utf8')).configurations;
  const other = structuredClone(project.configurations[0]);
  other.id = 2;
  project.configurations.push(other);
  const get = (p:SystemConfiguration) => p.configurations.map(c=>c.opticalSubsystems[0]).map(g=>{
    if (g.source!=='rows') throw Error('Expected the sequential sample');
    return g.rows[1];
  });
  const [first,second]=get(project);
  const target={groupId:other.opticalSubsystems[0].id,surfaceId:surfaceIdentity(first)};
  return {project,first,second,target,get};
}

test('nearest glasses use the optimizer ranking, the current catalog ID and an index-only fallback',()=>{
  const byNumbers=glassReference('1.6130',59.3)!;
  const candidates=nearbyGlasses(byNumbers);
  const expected=findSimilarGlassesByNdVd(1.613,59.3,20).map(x=>x.name);
  expect(candidates.slice(0,20).map(catalogMaterialName)).toEqual(expected);
  expect(candidates[0]).toMatchObject({name:'K-PSK200',manufacturer:'SUMITA'});
  expect(candidates.every(g=>g.nd>1 && g.vd>0)).toBe(true);
  const byName=glassReference('SCHOTT/N-BK7',1)!;
  expect(byName.vd).toBeCloseTo(64.16733624,6);
  const neighbors=nearbyGlasses(byName);
  expect(neighbors).not.toContain(byName.glass);
  expect(neighbors[0].name).toBe('N-BK7HT');
  const byIndex=nearbyGlasses(glassReference('1.613')!);
  expect(byIndex.every((g,i)=>i===0 || Math.abs(g.nd-1.613)>=Math.abs(byIndex[i-1].nd-1.613))).toBe(true);
  for (const v of ['AIR','MIRROR','null','unknown','']) expect(glassReference(v)).toBeUndefined();
});

test('equal indices can have different dispersion, including after a common value change, reset and reopen',()=>{
  const {project,first,second,target,get}=setup();
  second.abbe=35;
  const before=project.configurations.map(scanInputSignature);
  editConfigurationLensValue(project,target,'material','common','1.613',1,50);
  expect([first.abbe,second.abbe]).toEqual([50,35]);
  expect(lensValueScope(first,'material')).toBe('common');
  expect(lensValueScope(second,'material')).toBe('override');
  expect(scanInputSignature(project.configurations[0])).not.toBe(before[0]);
  expect(scanInputSignature(project.configurations[1])).toBe(before[1]);
  editConfigurationLensValue(project,target,'material','override','N-F2',2);
  expect(second.abbe).toBeUndefined();
  expect(second.rindex).toBeUndefined();
  editConfigurationLensValue(project,target,'material','common','1.61',1,42);
  const saved=JSON.parse(JSON.stringify(project));
  editConfigurationLensValue(saved,target,'material','reset',undefined,2);
  for (const row of get(saved)) expect(row).toMatchObject({material:'1.61',rindex:1.61,abbe:42});
  editConfigurationLensValue(saved,target,'material','override','1.61',2,null);
  expect(get(saved).map(row=>numericAbbe(row))).toEqual([42,undefined]);
  editConfigurationLensValue(saved,target,'material','reset',undefined,2);
  expect(numericAbbe(get(saved)[1])).toBe(42);
});

test('the numeric medium reaches F, d and C rays and never overrides a catalog material',()=>{
  const {project,first,target}=setup();
  const spectrum=()=>[.4861327,.5875618,.6562725].map(w=>getRefractiveIndex(first,w));
  const check=(expected:number[])=>spectrum().forEach((n,i)=>expect(n).toBeCloseTo(expected[i],11));
  check([1.6201943287221683,1.6129981545806322,1.609856361940047]);
  editConfigurationLensValue(project,target,'material','override','1.613',1,30);
  check([1.627507617727174,1.6129980957462369,1.607073342461506]);
  editConfigurationLensValue(project,target,'material','override','1.613',1,null);
  check([1.613,1.613,1.613]);
  for(const bad of [-100,0,NaN,Infinity]) {
    expect(()=>editConfigurationLensValue(project,target,'material','override','1.613',1,bad)).toThrow(/Abbe/);
  }
  Object.assign(first,{optimizeRI:'V',vd:40,Abbe:41,abbe:42});
  editConfigurationLensValue(project,target,'material','override','N-BK7',1);
  expect(first.rindex).toBeUndefined();
  expect(first.abbe).toBeUndefined();
  expect(first.vd).toBeUndefined();
  expect(first.optimizeRI).toBeUndefined();
  expect(spectrum()[1]).toBeCloseTo(1.5168000345,9);
  editConfigurationLensValue(project,target,'material','override','1.55',1);
  expect(first.rindex).toBe(1.55);
  expect(first.abbe).toBeUndefined();
  check([1.55,1.55,1.55]);
});
