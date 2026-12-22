import { readFileSync } from 'node:fs';
import { parseGroupCsv } from '../data/discrete-table';

export const catalogCsv=readFileSync('tests/fixtures/discrete-groups.csv','utf8');
export const singletTable=()=>parseGroupCsv(catalogCsv,'Stock lens','38-576');
export const configuration=(file:any)=>file.configurations.configurations[0];
export const prescription=(file:any)=>configuration(file).opticalSubsystems[0].rows;

// Nominal 12 mm stock singlets. Geometry only, SILICA approximates 7980.
// Source links, coating exclusions and comparison tolerances are documented.
export function singlet(active=true) {
  const file=JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
  const c=configuration(file),sub=c.opticalSubsystems[0];
  c.name='Stock singlet';
  sub.name='Singlet';
  sub.rows=['object','stop','front','back','image'].map((name,i)=>({
    id:i, configurationSurfaceId:name, surfType:'Spherical', 'object type':['Object','Stop','','','Image'][i],
    radius:['INF','INF',12.92,0,'INF'][i], thickness:['INF',1,2.70,26,0][i],
    material:i===2?'N-BK7':'AIR', semidia:[15,1.5,5.5,5.5,12][i], apertureShape:'Circular',comment:name,
  }));
  sub.rows[3].lensCellControls={thickness:{mode:'V'}};
  sub.rows[3].lensConstraints={thickness:{min:13,max:34}};
  const fields=[0,3,6].map((yHeightAngle,i)=>({id:i+1,enabled:true,position:'Angle',xHeightAngle:0,yHeightAngle}));
  file.object=c.object=c.fieldSets[0].rows=fields;
  c.source=c.sourceSets[0].rows=file.source;
  if (active) c.discreteGroups=[singletTable()];
  const req=(file.systemRequirements as any[]).find(x=>x.operand==='SPOT_SIZE_ANNULAR');
  const {current,status,_violation,_contribution,...spot}=req;
  file.systemRequirements=[{...spot,id:1,param4:'64',rationale:'RMS spot radius (µm)'},
    {id:2,enabled:true,operand:'EFL',configId:String(c.id),param1:'',wavelengthScope:'2',fieldScope:'DEFAULT',
      op:'>=',target:22,tol:0,weight:1,sqpRole:'constraint',rationale:'EFL ≥ 22 mm'}];
  Object.assign(file.configurations.optimizationRules.runSettings,{grid:8,maxIterations:3,autoRender:false});
  return file;
}

// The position of the image plane is set by a stock spacer. Replacing the
// powered element alone or the spacer alone degrades the RMS spot.
export function pairedSinglet(scalar=false) {
  const file=singlet(),cfg=configuration(file),rows=prescription(file);
  const gap=rows[3];
  gap.thickness=23.4;
  gap.lensConstraints.thickness.allowedValues=[23.4,28.47];
  rows[2].lensCellControls={material:{mode:'V'},radius:{mode:'V'}};
  if (!scalar) cfg.discreteGroups.push({
    id:'Spacer',enabled:true,current:'short',
    columns:[{groupId:'sequential',surfaceId:'back',field:'thickness'}],
    candidates:[{id:'short',values:[23.4]},{id:'long',values:[28.47]}],
  });
  cfg.discreteSearch={strategy:'sensitivity',maxChanges:2,maxCandidates:3,probes:8,passes:1,iterations:3};
  return file;
}
