import {readFileSync} from 'node:fs';
import {setShape} from '../../src/analysis/surface-edit.mjs';
import {saveSurfaceProject} from '../../src/analysis/surface-contract.mjs';

// Recreate Cooke-Triplet-XY-v1.json from the distributed triplet. Preserve
// the original radii, variable controls and the eight image-height fields.
export function cookeXY() {
  const model=JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
  const group=model.configurations.configurations[0].opticalSubsystems.find(g=>g.id==='sequential');
  setShape(group.rows[1],{version:1,kind:'graph',base:{kind:'conic',c:0,k:0},deformations:[
    {id:'d1',kind:'xy',terms:[{i:2,j:1,a:0.003141592653589793}],Lx:9,Ly:9},
  ]});
  const id='triplet-s1.d1.xy.2.1';
  group.surfaceV1={
    version:1,fieldNumber:1,wavelengthNm:1000*0.5875618,spotReference:'chief',includeReference:true,
    pupilRule:{version:1,kind:'gaussDisk',rings:3,innerRatio:0,phaseRad:0,normalization:'mean',domain:'stop',illumination:'uniform'},
    optimization:{iterations:5,minimumThroughput:0,targets:[{id:'spotRmsUm',target:0,scale:100}],variables:[{id}]},
    editor:{method:'adRequired'},wavefront:{reference:{kind:'detector'},sign:'rayMinusChief',remove:['piston']},
    gradient:{mode:'adRequired',variables:[id]},
  };
  return saveSurfaceProject(model);
}

// Common lens values exercise the same persistence path as shared LDE cells.
export function commonXY({zero=false}={}) {
  const model=cookeXY();
  const rows=model.project.configurations.configurations[0].opticalSubsystems.find(g=>g.id==='sequential').rows;
  const radii=[23,-72,-32,28,null,70,-23];
  const distances=[5.638622617254274,2.0859047457974076,3.4948036342063915,1.4165867667148397,
    2.0389416386106145,5.809654242691423,43.216850774396164];
  for (let j=0;j<7;j++) {
    const r=rows[j+1];
    r.thickness=distances[j];
    r.configurationLensValues={':thickness':{common:r.thickness}};
    if(radii[j]!=null) {
      r.radius=zero && j>0 ? 0 : radii[j];
      r.configurationLensValues[':radius']={common:r.radius};
    }
  }
  rows[1].shape.base.c=1/23;
  model.project.systemRequirements.forEach(r=>Object.assign(r,{current:null,status:'Pending',_violation:null,_contribution:null,score:null}));
  return model;
}
