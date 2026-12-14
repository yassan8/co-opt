// Mode ids match requirement_curve in rust-wasm/src/requirements.rs.
export const diagrams = {
  SA_AT:{mode:0, name:'Longitudinal spherical aberration', ja:'縦球面収差', driver:'pupil',unit:'µm'},
  FIELD_M_AT:{mode:1, name:'Meridional field curvature', ja:'像面湾曲（メリジオナル）', driver:'field', unit:'µm'},
  FIELD_S_AT:{mode:2, name:'Sagittal field curvature', ja:'像面湾曲（サジタル）', driver:'field', unit:'µm'},
  AST_AT:{mode:3, name:'Astigmatism (M − S)', ja:'非点収差（M − S）', driver:'field', unit:'µm'},
  DIST_AT:{mode:4, name:'Distortion', ja:'歪曲収差', driver:'field', unit:'%'},
  COMA_AT:{mode:5, name:'Coma (even part of ray fan)', ja:'コマ収差（横収差の偶成分）', driver:'fan', unit:'µm'},
  TA_M_AT:{mode:6, name:'Meridional ray fan', ja:'横収差（メリジオナル）', driver:'fan', unit:'µm'},
} as const;
export type DiagramMetric = keyof typeof diagrams;
export function isDiagramMetric(value:unknown):value is DiagramMetric {
  return typeof value==='string' && Object.prototype.hasOwnProperty.call(diagrams,value);
}
export const diagramMetrics=Object.keys(diagrams) as DiagramMetric[];
export const diagramDefinitions=Object.fromEntries(diagramMetrics.map(key=>{
  const m=diagrams[key];
  return [key,{
    name:m.name+' ('+m.unit+')',
    description:m.name+' at a normalized diagram coordinate ('+m.unit+').',
    parameters:[
      {key:'param1',label:'λ idx',description:'Source row (blank = primary)'},
      ...(m.driver==='fan'?[{key:'param2',label:'Field idx',description:'Object row (1-based)'}]:[]),
      {key:'param3',label:m.driver==='field'?'Normalized field':'Normalized pupil',
        description:key==='TA_M_AT'?'-1 … +1':'0 … 1'},
    ],
    notes:key==='COMA_AT'?'[T(+p) + T(−p)] / 2 − T(0). Includes higher even orders.':
      'Interpolate between adjacent real-ray samples. Missing rays are not extrapolated.',
  }];
}));
export interface DiagramResult {
  coordinate:number;
  at:(normalized:number)=>number;
  value:number;
  points:Array<[number,number]>;
  wavelength:number;
}
