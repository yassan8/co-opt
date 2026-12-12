import {readFileSync} from 'node:fs';

// Tests of bulk editing, missing field references and merging need a separate
// requirement for every field/wavelength pair. The shipped sample uses one row.
export function expandedTriplet() {
  const model = JSON.parse(readFileSync('Examples/Cooke Triplet Start.json','utf8'));
  const rows = model.systemRequirements;
  const spot = rows[2];
  const items = model.object.flatMap((_:unknown,i:number)=>model.source.map((_:unknown,j:number)=>({
    ...spot, fieldScope:String(i+1), wavelengthScope:String(j+1), param2:String(i+1),
    current:undefined, status:undefined, _violation:undefined, _contribution:undefined,
  })));
  rows.splice(2,1,...items);
  rows.forEach((row:any,i:number)=>{row.id=i+1;});
  return model;
}
