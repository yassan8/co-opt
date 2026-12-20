import {readFileSync} from 'node:fs';
import {setShape} from '../../src/analysis/surface-edit.mjs';
import {saveSurfaceProject} from '../../src/analysis/surface-contract.mjs';

// Centered plano-convex N-BK7 singlet in air. Each spherical annulus has a
// known constant circumferential power at the d line. No clinical lens data.
export const nd=1.5168000345005885;
export function zoneLens({outer=22,goals=false}={}) {
  const model=JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
  const config=model.configurations.configurations[0];
  const group=config.opticalSubsystems.find(g=>g.id==='sequential');
  group.name='同心2ゾーン単レンズ';
  config.name='中心 20 D · 外周 22 D';
  const surface=(id,role,comment,material,thickness,semidia)=>({
    id,'object type':role,surfType:'Spherical',radius:'INF',thickness,material,semidia,
    apertureShape:'Circular',configurationSurfaceId:'demo-s'+id,conic:0,comment,
  });
  group.rows=[
    surface(0,'Object','無限遠物体','AIR','INF',3),
    surface(1,'Stop','2ゾーン・前面','N-BK7',2,3),
    surface(2,'','平面・後面','AIR',46,3.2),
    surface(3,'Image','像面','AIR',0,3),
  ];
  const zone=(id,innerMm,d)=>({id,innerMm,c:d/(1000*(nd-1)),k:0,a2:0,a4:0,a6:0,a8:0,a10:0,a12:0});
  setShape(group.rows[1],{version:1,kind:'graph',deformations:[],base:{kind:'multiZone',
    zones:[zone('z1',0,20),zone('z2',1.5,outer)]}});
  const id='demo-s1.base.zone.z2.c';
  group.surfaceV1={
    version:1,fieldNumber:1,wavelengthNm:1000*0.5875618,spotReference:'chief',includeReference:true,
    pupilRule:{version:1,kind:'gaussDisk',rings:6,innerRatio:0,phaseRad:0,normalization:'mean',domain:'stop',illumination:'uniform'},
    optimization:{iterations:10,minimumThroughput:0,targets:[{id:'spotRmsUm',target:0,scale:100}],variables:[{id,scale:.002}]},
    editor:{method:'adRequired'},wavefront:{reference:{kind:'detector'},sign:'rayMinusChief',remove:['piston']},
    gradient:{mode:'adRequired',variables:[id]},
  };
  model.object=config.object=config.fieldSets[0].rows=[{id:1,enabled:true,position:'Angle',xHeightAngle:0,yHeightAngle:0,angle:0}];
  model.systemData=config.systemData={referenceFocalLength:'',paraxialWorkingFNumber:50/6,entrancePupilDiameterMm:6};
  const metric=(id,operand,inner,high,target,rationale,mode='surface',op='=')=>({
    id,operand,configId:String(config.id),enabled:true,fieldScope:'DEFAULT',wavelengthScope:'PRIMARY',
    param1:'2',param2:mode,param3:'1',param4:String(inner),param5:String(high),
    sqpRole:'objective',op,target,tol:0,weight:1,rationale,current:null,status:'Pending',
  });
  const power=metric(1,'ZONE_POWER',1.5,3,22,'外周の面屈折力を22 Dに設定');
  model.systemRequirements=goals?[power]:[
    power,metric(2,'ZONE_ADD',1.5,3,2,'外周と近軸の面屈折力差は2 D'),
    metric(3,'ZONE_SPREAD',1.5,3,0,'外周の面屈折力の標準偏差'),
    metric(4,'ZONE_POWER',0,3,21.5,'平均21.5 Dに対し内側20 Dと外側22 Dは不適合'),
    metric(5,'ZONE_POWER',1.5,3,22,'軸上平行光の後頂点屈折力（外周の下限）','system','>='),
  ];
  return saveSurfaceProject(model);
}
