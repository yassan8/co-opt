// One browser function for the shipping Web bundle and the installed WebView.
// Prescriptions are in mm, source wavelengths in µm, field angles in degrees.
// Do not replace a missing measurement by zero or the editor penalty.
export async function measureRequirements(michelson) {
  async function extraRequirements(michelson) {
    const editor = Object.create(window.meritFunctionEditor);
    const original = window.__cooptSystemConfig, override = window.__cooptPreferRuntimeSystemConfig;
    const oldCounters = window.__cooptRequirementKernels;
    const counts = window.__cooptRequirementKernels = {};
    const out = {};
    try {
      const config = michelson.configurations.configurations[0];
      editor.getPortRouteConfiguration = () => config;
      editor._runtimeCache = new Map();
      const types = ["ROUTE_OPL","ROUTE_OPD","ROUTE_CX","ROUTE_CY","ROUTE_POWER","ROUTE_SPOT","ROUTE_PSF_RMS","ROUTE_WFE","ROUTE_STREHL","ROUTE_MTF","ROUTE_VIS"];
      const operands = types.map(operand=>({
        operand, configId:config.id, param1:(operand==='ROUTE_OPD'||operand==='ROUTE_VIS')?'michelson-camera':'measurement',
        param2:operand==='ROUTE_MTF'?'10':'',param3:'A',param4:'25',param5:'1',
      }));
      const values = await editor.calculatePortRouteOperandsBatchAsync(operands);
      types.forEach((type,i)=>out[type]=values[i]);

      const make=(name,r)=>({id:name,source:'rows',name,visible:true, positionMm:[0,0,0],rotationDeg:[0,0,0],
        rows:[['Object','INF',0,'AIR'],['',r,0,'N-BK7'],['',-r,10,'AIR'],['Image','INF',0,'AIR']]
          .map(([kind,radius,thickness,material],id)=>({
            id, 'object type':kind,surfType:'Spherical',radius,thickness,material,semidia:5,comment:'',configurationSurfaceId:name+id
          }))});
      const pair = {id:1,name:'Pair',metadata:{},schemaVersion:'1',opticalSystem:[],object:[],blocks:[],systemData:{},
        source:[{wavelength:.5875618,primary:true}],opticalSubsystems:[make('Rear',60),make('Front',40)],subsystemRouting:'explicit',
        subsystemConnections:[{from:'Front',to:'Rear',align:true}]};
      window.__cooptPreferRuntimeSystemConfig=true;
      window.__cooptSystemConfig={activeConfigId:1,configurations:[pair],systemRequirements:[],meritFunction:[],optimizationRules:{}};
      for (const operand of ['CONNECTED_LENGTH','CONNECTED_EFL']) {
        out[operand]=await editor.calculateOperandValueAsync({operand,configId:1,param1:'Front'});
      }
      const api = window.__cooptSurfaceOriginsModule;
      out.FRINGE_RMS_DN=api.requirement_fringe(Float64Array.of(1,-1,3,-3),5);
      const profile=api.requirement_profile(Float64Array.of(4,0,3,1,2,2),Float64Array.of(-2,3,0,4,2,2),2,2,2);
      out.PROFILE_RMS_UM=profile[4];
      const arm=(id,setting,first,last)=>({id,name:id,visible:true,source:'route',setting,first,last});
      const route=setting=>({setting,surfaces:[0,1,2,3].map((z,i)=>({
        id:i+1,label:'S'+(i+1),overrides:[],
        prescription:['SUT S','CUY 0','SREF 1 '+z,'CIR 3','GLA '+(i===1&&setting===1?'N-BK7':'AIR')]
      }))});
      const plate={
        id:1,name:'Parallel paths',schemaVersion:'1',metadata:{},opticalSystem:[],object:[],systemData:{},
        source:[{wavelength:.55,primary:true}],
        interferometerPrescription:{name:'Plate',design:{detectorSurface:4,routes:[route(1),route(2)]}},
        opticalSubsystems:[arm('input',1,1,2),arm('M',1,2,3),arm('R',2,2,3),arm('output',1,3,4)],
        subsystemRouting:'explicit',
        subsystemConnections:[['input','M'],['input','R'],['M','output'],['R','output']].map(([from,to])=>({from,to,align:false})),
      };
      window.__cooptSystemConfig={activeConfigId:1,configurations:[plate],systemRequirements:[],meritFunction:[],optimizationRules:{}};
      for(const operand of ['PHASE_DIFF','PHASE_PV','PHASE_RMS']){
        const single=operand==='PHASE_DIFF';
        out[operand]=await editor.calculateOperandValueAsync({operand,configId:1,param1:'M',param2:500,param3:single?550:600,param4:single?0:3,param5:0});
      }
      return {out,counts,native:!!api.native};
    } finally {
      window.__cooptSystemConfig=original;
      window.__cooptPreferRuntimeSystemConfig=override;
      window.__cooptRequirementKernels=oldCounters;
    }
  }
  const previous = window.__cooptRequirementKernels;
  const started = performance.now();
  try {

    const editor=Object.create(window.meritFunctionEditor);
    const sample=[['Object','INF','INF','AIR',15], ['',22.748,5.639,'N-BK7',9], ['',-84.25,5.17,'AIR',9], ['',-24.01,3.5,'N-F2',8], ['',31.07,2.17,'AIR',8], ['Stop','INF',2.6,'AIR',4.15], ['',54.78,5.15,'N-BK7',8], ['',-21.02,38.77,'AIR',8], ['Image','INF',0,'AIR',21.633]].map(([kind,radius,thickness,material,semidia],id)=>({id,'object type':kind,radius,thickness,material,semidia,surfType:'Spherical',conic:0}));
    const source=[0.4861327,0.5875618,0.6562725].map((wavelength,i)=>({id:i+1,wavelength,weight:1,primary:i===1?'Primary Wavelength':''}));
    const object=[0,6,12].map((yHeightAngle,i)=>({id:i+1,enabled:true,position:'Angle',xHeightAngle:0,yHeightAngle}));
    editor.getOpticalSystemDataByConfigId=()=>sample;
    editor.getConfigTablesByConfigId=()=>({source,object});
    editor._runtimeCache=new Map();
    const available = editor.availableOperands();
    const counts = window.__cooptRequirementKernels = {};
    const backend = {};
    const wavefront = [];
    const observer = {mark(){}, record(){}, response(stage,result) {
      if (stage==='Wavefront (OPD)') wavefront.push({
        engine:result.backend, count:result.hitCount, grid:result.gridSize,
        sampling:result.pupilSamplingMode, radius:result.effectivePupilRadiusMm,
        reference:result.currentReferenceSphereRadiusMm, wl:result.wavelengthUm,
      });
    }};
    editor.stampRequirementBackend = (family,raw) => {backend[family] = raw.backend;};
    const cases = {
      FL: [2],
      EFL: [2],
      PP1: [2,1,7],
      PP2: [2,1,7],
      BFL: [2],
      IMD: [2],
      OBJD: [2],
      TSL: [2],
      BEXP: [2],
      EXPD: [2],
      EXPP: [2],
      ENPD: [2],
      HFOV: [],
      ENPP: [2],
      ENPM: [2],
      PMAG: [2],
      FNO_OBJ: [2],
      FNO_IMG: [2],
      FNO_WRK: [2],
      NA_OBJ: [2],
      NA_IMG: [2],
      EFFL: [2,1,7],
      TOT3_SPH: [2],
      TOT3_COMA: [2],
      TOT3_ASTI: [2],
      TOT3_FCUR: [2],
      TOT3_DIST: [2],
      TOT3_PETZ: [2],
      TOT_LCA: [2],
      TOT_TCA: [2],
      SPOT_SIZE_ANNULAR: [2,2,"rms",21],
      SPOT_SIZE_RECT: [2,2,"rms",21],
      MTFT: [2,2,"",10,32],
      MTFS: [2,2,"",10,32],
      MTFA: [2,2,"",10,32],
      LA_RMS_UM: [2],
      SA: [2],
      TA_RMS_UM: [2,2,"total",21],
      LCA_RMS_UM: [9],
      CRA_DEG: [2,2],
      DIST: [2],
      OPD_RMS_WAVES: [2,2,16],
      ZERN_COEFF: [2,2,"waves",16,4],
      EDGE: [2,3],
      ALL_EDGE_ELEMENT: ["MIN",3],
      EDGE_AIR: [2,3],
      ALL_EDGE_AIR: ["MIN"],
      CTCT: [1],
      RADI: [1],
      RADI_ALL: ["MIN"],
      SDIST: [1,7],
      GAP: ["MIN"],
      THIC: ["MIN"],
      REQMATH: ["a","-","b"],
      ZONE_POWER: [2,'surface',1,1,2],
      ZONE_ADD: [2,'surface',1,1,2],
      ZONE_SPREAD: [2,'surface',1,1,2],
      LENS_DPTR: [2,'',1],
      IMAGE_DPTR: [2],
      DEFOCUS_DPTR: [2],
      SA_AT: [2,3,0.5],
      FIELD_M_AT: [2,3,0.5],
      FIELD_S_AT: [2,3,0.5],
      AST_AT: [2,3,0.5],
      DIST_AT: [2,3,0.5],
      TA_M_AT: [2,3,0.5],
      COMA_AT: [2,3,0.5],
    };
    const out = {};
    const currentById = new Map([['a',17],['b',4]]);
    for (const [operand,parameters] of Object.entries(cases)) {
      const row = {operand,configId:1, __reqEvaluationState:{currentById}};
      parameters.forEach((value,i)=>row['param'+(i+1)]=String(value));
      if (operand==='OPD_RMS_WAVES' || operand==='ZERN_COEFF') editor.executionOwner=observer;
      try { out[operand] = await editor.calculateOperandValueAsync(row); }
      finally { delete editor.executionOwner; }
    }
    const api = window.__cooptSurfaceOriginsModule;
    const limits = api.requirement_limits(Float64Array.of(1,2,3), 1, 1, 1, 4);
    const missing = api.requirement_conditions(Float64Array.of(2,1,NaN,NaN,7,6),1);
    const invalid = await editor.calculateOperandValueAsync({operand:'REQMATH',param1:'a',param2:'/',param3:'zero',
      __reqEvaluationState:{currentById:new Map([['a',1],['zero',0]])}});
    const angles = [];
    for (const wl of ['1','2','3']) angles.push(await editor.calculateOperandValueAsync({
      operand:'CRA_DEG',param1:'2',param2:wl,configId:1}));
    const defocus = await editor.calculateOperandValueAsync({operand:'ZERN_COEFF',param1:'2',param2:'2',
      param3:'um',param4:'16',param5:'N4',configId:1});
    const spherical = {};
    for (const param1 of ['1','2','3','','.5875618','.55']) {
      spherical[param1] = await Promise.all(['SA','LA_RMS_UM'].map(operand =>
        editor.calculateOperandValueAsync({operand,param1,configId:1})));
    }
    // Absolute merit and the SQP residual use different weight conventions.
    const penalties = [ [0,50], [2,50], [1,49], [2,49], [1,50] ].map(([op,target]) => {
      const result = api.requirement_limits(Float64Array.of(out.EFL),op,target,0,4);
      return [result[2],result[3]];
    });
    const finiteSample = sample.map((row,index)=>index ? row : {...row,thickness:250});
    const finiteEditor = Object.create(editor);
    finiteEditor.getOpticalSystemDataByConfigId=()=>finiteSample;
    finiteEditor.getConfigTablesByConfigId=()=>({source,object:[{
      id:1,enabled:true,position:'Rectangle',xHeightAngle:0,yHeightAngle:0,
    }]});
    finiteEditor._runtimeCache=new Map();
    const finiteObject={};
    for (const operand of ['OBJD','FNO_OBJ','NA_OBJ']) {
      finiteObject[operand]=await finiteEditor.calculateOperandValueAsync({operand,param1:'2',configId:1});
    }
    const extra = await extraRequirements(michelson);
    const all={...out,...extra.out};
    // Each live operand must also enter the same batched SQP path on Web
    // and Desktop. Use different operators and tolerances on successive rows.
    const inputs=[],expected=[],signed=[];
    let cost=0,total=0;
    for(const [i,key] of available.entries()){
      const value=all[key],op=i%3,target=value+(i%2?1:-1)*2,tol=(i%5)/8,weight=(i%4)+1;
      inputs.push(value,op,target,tol,weight,1,i);
      const r=api.requirement_limits(Float64Array.of(value),op,target,tol,weight);
      cost+=r[3]*r[3];total+=r[2];
      expected.push(r[0],r[2],r[3]);
      signed.push(Math.sqrt(weight)*r[4]);
      if(op===0)signed.push(Math.sqrt(weight)*r[5]);
    }
    const scores=api.requirement_sweep(new Float64Array(inputs),1000);
    // A zero-target spot row pools its fields once. The independent
    // per-field limits still contribute their weighted excesses.
    const mixed=api.requirement_table_sweep(Float64Array.of(
      3,0,0,0,2,0,0,0,2, 4,0,0,0,2,0,1,0,2,
      8,1,5,0,3,0,2,1,-1, 1,2,2,0,4,1,3,2,-1),1000);
    if(mixed.length!==15 || Math.abs(mixed[1]-(2*Math.sqrt(12.5)+13))>1e-12 || mixed[14]!==2)
      throw Error('Mixed RMS and limit scores differ from the requirements table');
    const check=[cost,total,...expected,...signed];
    const verified=scores.length===check.length && check.every((v,i)=>Number.isFinite(v)&&Math.abs(v-scores[i])<=1e-10+1e-10*Math.abs(v));
    return {available,out:all,sweep:verified?available.length:0,native:extra.native, backend, wavefront,
      counts:{...counts,...extra.counts}, angles, spherical, penalties, defocus, invalid, finiteObject,
      violation:limits[12], contribution:limits[14], worst:missing[0], elapsed:performance.now()-started};
  } finally {
    window.__cooptRequirementKernels=previous;
  }
}

// Regression anchors for one prescription, independent of external comparison.
// THIC excludes the zero-thickness image. Zernike units are converted once.
export const reference = {
  FL: 49.96041961080653,
  EFL: 49.96041961080653,
  PP1: 14.662181600412595,
  PP2: -11.049068906317551,
  BFL: 38.91135070448898,
  IMD: 38.91135070448898,
  OBJD: 0,
  TSL: 62.999,
  BEXP: 1.204648482638934,
  EXPD: 9.998582405903154,
  EXPP: -46.03326086930742,
  ENPD: 10.851574776124798,
  HFOV: 12,
  ENPP: 18.92437148004286,
  ENPM: 1.3074186477258791,
  PMAG: 0,
  FNO_OBJ: 0,
  FNO_IMG: 4.603978744239726,
  FNO_WRK: 4.6039787442397255,
  NA_OBJ: 0,
  NA_IMG: 0.10860171772634174,
  EFFL: 49.96041961080653,
  TOT3_SPH: 0.00001996165753954293,
  TOT3_COMA: 0.000017306416003401635,
  TOT3_ASTI: 0.000014866439810711392,
  TOT3_FCUR: 0.013206606940450599,
  TOT3_DIST: 0.011896912551465364,
  TOT3_PETZ: 0.013191740500639888,
  TOT_LCA: 0.0008309308999199065,
  TOT_TCA: 0.00004965002653746237,
  // 21 requested rays, including the rim. 17 pass the physical semi-diameters.
  SPOT_SIZE_ANNULAR: 24.630745367728494,
  SPOT_SIZE_RECT: 23.415068205030842,
  MTFT: 0.6805964838959889,
  MTFS: 0.5028148341002405,
  MTFA: 0.5917056589981147,
  ROUTE_OPL: 540.6179756256983,
  ROUTE_OPD: 0.0005611110647123496,
  ROUTE_CX: 1.536583288601783e-14,
  ROUTE_CY: -0.19757239905586552,
  ROUTE_POWER: 0.000025000000000000008,
  ROUTE_SPOT: 1.1769808894597567,
  ROUTE_PSF_RMS: 1176.9808894597566,
  ROUTE_WFE: 10.953183691091374,
  ROUTE_STREHL: 0,
  ROUTE_MTF: 0.9999999984141632,
  ROUTE_VIS: 1,
  LA_RMS_UM: 212.82172594920297,
  SA: 723.3085865021707,
  TA_RMS_UM: 36.51842051057832,
  LCA_RMS_UM: 0.3971311202376816,
  CRA_DEG: 6.509347590199438,
  DIST: 0.2538072528898111,
  OPD_RMS_WAVES: 0.853418228136525,
  ZERN_COEFF: 0.6591398767637752,
  // Signed circular sections at 3 mm, checked with Optiland edge_thickness.
  EDGE: 5.386883312043705,
  ALL_EDGE_ELEMENT: 3.8333325850026725,
  EDGE_AIR: 5.035270223634244,
  ALL_EDGE_AIR: 1.8915962561215718,
  CTCT: 5.639,
  RADI: 22.748,
  RADI_ALL: 21.02,
  SDIST: 24.229,
  GAP: 2.17,
  THIC: 3.5,
  REQMATH: 13,
  PHASE_DIFF: 100.06097405460287,
  PHASE_PV: 182.33757466528527,
  PHASE_RMS: 64.61920486996773,
  CONNECTED_LENGTH: 20,
  CONNECTED_EFL: 25.89647224088161,
  FRINGE_RMS_DN: 114.03946685248928,
  PROFILE_RMS_UM: 0.5773502691896257,
  // N-BK7 Sellmeier at 587.5618 nm, spherical R = 22.748 mm
  ZONE_POWER: 22.718482262202762,
  ZONE_ADD: 0,
  ZONE_SPREAD: 0,
  // Thick lens in air, image vergence, and its difference from the BFL above.
  LENS_DPTR: 28.334516711719104,
  IMAGE_DPTR: 1000/38.77,
  DEFOCUS_DPTR: 1000/38.77-1000/38.91135070448898,
  SA_AT: -41.367401646508924,
  // All three use the same Rust pupil fan and on-axis focus reference.
  FIELD_M_AT: -61.47479597024183,
  FIELD_S_AT: -203.35552224156987,
  AST_AT: 141.88072627132806,
  DIST_AT: 0.05427463849566255,
  TA_M_AT: -36.97073410977184,
  COMA_AT: -36.65113002904732,
};

export function compareRequirements(measured,native) {
  const keys=Object.keys(reference);
  if (measured.native!==native) throw Error('Wrong requirement engine');
  const mismatches=[];
  if(measured.sweep!==keys.length) mismatches.push({key:'batched merit',count:measured.sweep});
  if (measured.wavefront?.length!==2 || measured.wavefront.some(p=>p.sampling!=='entrance' ||
      p.grid!==17 || p.count!==197 || p.wl!==0.5875618 || !p.engine?.includes(native?'native-rust':'rust-wasm'))) {
    mismatches.push({key:'wavefront geometry', measured:measured.wavefront});
  }
  const close=(key,value,expected,atol=1e-8,rtol=1e-8)=>{
    if (!Number.isFinite(value) || Math.abs(value-expected)>atol+rtol*Math.abs(expected)) {
      mismatches.push({key,value,expected});
    }
  };
  for(const key of new Set([...keys,...measured.available])) {
    if (!measured.available.includes(key) || !(key in reference)) {
      mismatches.push({key,reason:'inspector changed'});
    } else close(key,measured.out[key],reference[key]);
  }
  [6.509232768532328,6.509347590199437,6.508823899330434].forEach((v,i)=>close('CRA_DEG-'+(i+1),measured.angles[i],v));
  for (const key of ['', '2', '.5875618']) {
    close('primary SA ' + key, measured.spherical[key][0], measured.out.SA);
    close('primary LA ' + key, measured.spherical[key][1], measured.out.LA_RMS_UM);
  }
  close('finite OBJD',measured.finiteObject.OBJD,250);
  close('finite FNO_OBJ',measured.finiteObject.FNO_OBJ,24.782059473222226);
  close('finite NA_OBJ',measured.finiteObject.NA_OBJ,0.020175885726537994);
  close('SA 550nm', measured.spherical['.55'][0], 720.0737776857551);
  close('meridional - sagittal', measured.out.AST_AT, measured.out.FIELD_M_AT-measured.out.FIELD_S_AT,1e-10,1e-12);
  close('N4-um',measured.defocus,measured.out.ZERN_COEFF*0.5875618,1e-12,1e-12);
  close('invalid division',measured.invalid,1e9,0,0);
  close('invalid cell precedence',measured.worst,1,0,0);
  close('violation',measured.violation,1,0,0);
  close('contribution',measured.contribution,4,0,0);
  for (const k of ['paraxial','cardinal','HFOV','REQMATH','route','ROUTE_OPD','ROUTE_VIS','CONNECTED_LENGTH',
    'CONNECTED_EFL','PHASE_DIFF','PHASE_PV','PHASE_RMS','ZERN_COEFF','LA_RMS_UM','SA','TA_RMS_UM','LCA_RMS_UM','DIST','distortion_shift','MTFT','MTFS','MTFA',
    'EDGE','ALL_EDGE_ELEMENT','EDGE_AIR','ALL_EDGE_AIR','CTCT','RADI','RADI_ALL','SDIST','GAP','THIC',
    'ZONE_POWER','ZONE_ADD','ZONE_SPREAD','LENS_DPTR','IMAGE_DPTR','DEFOCUS_DPTR','SA_AT','FIELD_M_AT','FIELD_S_AT','AST_AT','DIST_AT','TA_M_AT','COMA_AT']) {
    if (!(measured.counts[k]>0)) mismatches.push({key:k,reason:'missing Rust call'});
  }
  for (const k of ['seidel','spot','cra','distortion']) {
    const backend = String(measured.backend[k] || '');
    if (!backend.includes(native?'native-rust':'rust-wasm')) mismatches.push({key:k,backend});
  }
  if (mismatches.length) throw Error('Requirement failures: '+JSON.stringify(mismatches));
  return {operands:keys.length,native,elapsedMs:Math.round(measured.elapsed),auxiliary:18};
}
