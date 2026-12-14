import fs from 'node:fs';
import path from 'node:path';
import { createDefaultToleranceStudy, listToleranceCandidates } from '../analysis/tolerance-study.ts';
import { lensSurface, createSequentialPrescription, surfaceIdentity } from '../data/optical-subsystems.ts';
import { setCellControl } from '../data/lens-cell-controls.ts';

const dir=path.resolve(process.argv[2]);
fs.mkdirSync(dir,{recursive:true});
const rows=[{...lensSurface(0,'Object'),thickness:'INF'},
  {...lensSurface(1),radius:50,thickness:5,material:'N-BK7',semidia:6,__commandStop:true,__commandStopSemidia:5},
  {...lensSurface(2),radius:-50,thickness:47.5,semidia:6,material:'AIR'},lensSurface(3,'Image')];
const group=createSequentialPrescription(rows);
setCellControl(group,group.rows[1],'radius',{mode:'V'});
setCellControl(group,group.rows[2],'radius',{mode:'S',sourceId:surfaceIdentity(group.rows[1]),scale:-1,offset:0});
const source=[{id:1,wavelength:0.5875618,weight:1,primary:'Primary Wavelength'},
  {id:2,wavelength:0.4861327,weight:0.5},{id:3,wavelength:0.6562725,weight:0.5}];
const object=[{id:1,name:'Axial',position:'Angle',xHeightAngle:0,yHeightAngle:0,enabled:true},
  {id:2,name:'Off-axis',position:'Angle',xHeightAngle:0,yHeightAngle:1,enabled:true}];
const systemData={entrancePupilDiameterMm:10};
const requirements=[{id:1,operand:'EFL',configId:1,param3:'Y',target:50,tolerance:0.05,weight:1,operator:'=',enabled:true}];
const config={id:1,schemaVersion:'1',name:'Singlet',metadata:{},source,object,systemData,meritFunction:[],systemRequirements:requirements,opticalSubsystems:[group]};
const system={activeConfigId:1,configurations:[config]};
const candidate=listToleranceCandidates(system).find(v=>v.unit==='mm' && /radius/i.test(v.id+' '+v.label))??listToleranceCandidates(system)[0];
if(!candidate)throw Error('Fixture has no tolerance parameters');
const study=createDefaultToleranceStudy();
study.parameters=[{id:'radius-tol',enabled:true,configId:'1',variableRef:candidate.id,label:candidate.label,unit:candidate.unit,minusTolerance:.01,plusTolerance:.01,distribution:'normal',sigmaMode:'three-sigma'}];
study.runSettings={...study.runSettings,trials:10,compensate:false};system.toleranceStudies=[study];
fs.writeFileSync(path.join(dir,'singlet.json'),JSON.stringify({source,object,systemData,meritFunction:[],systemRequirements:requirements,configurations:system}));
