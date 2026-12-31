// Synthetic monochromatic singlet shared by source and packaged CLI tests.
export function directExample() {
  const source = [{id:1, wavelength:.5876, primary:'Primary Wavelength', weight:1}];
  const object = [0,4].map((angle,i) => ({id:i+1,enabled:true,angle,position:'Angle',
    xHeightAngle:0,yHeightAngle:angle}));
  function row(id,type,radius,thickness,material='AIR',semidia=12) {
    return {id,'object type':type,radius,thickness,material,semidia,configurationSurfaceId:'s'+id,
      apertureShape:'Circular',surfType:'Spherical',conic:0};
  }
  const rows = [row(0,'Object','INF','INF'),row(1,'',50,4,'1.5'),row(2,'',-50,3),
    row(3,'Stop','INF',45,'AIR',3),row(4,'Image','INF',0)];
  rows[3].lensCellControls = {semidia:{mode:'V',scale:.1}};
  rows[3].lensConstraints = {semidia:{min:2,max:4}};
  const rule = (id,operand,op,target,...params) => ({
    id, operand,op,target,configId:'1',enabled:true,sqpRole:op==='='?'objective':'constraint',
    weight:1,tol:0,...Object.fromEntries(params.map((v,i)=>['param'+(i+1),String(v)])),
  });
  const systemRequirements = [
    rule(1,'ENPD_REAL','>=',0,1),rule(2,'HFOV','>=',4),rule(3,'REQMATH','=',28,1,'*',2),
    rule(4,'OPD_RMS_WAVES','<=',100,1,2,32),rule(5,'REAY','>=',0,1,0,1,1,1),
  ];
  const cfg = {id:1,sourceSets:[{id:'source-default',rows:source}],object,fieldSets:[{id:'field-default',rows:object}],
    opticalSubsystems:[{id:'sequential',name:'Singlet',source:'rows',pathId:'main',visible:true,
      positionMm:[0,0,0],rotationDeg:[0,0,0],rows}],systemData:{opdReferenceMode:'real-exit-pupil'},systemRequirements};
  const model = {source,object,systemRequirements,configurations:{activeConfigId:1,configurations:[cfg],systemRequirements}};
  const options = {configurationId:1,method:'slsqp',grid:32,maxIterations:8,
    inequalityConstraints:true,includeModel:true};
  return {model,options};
}
