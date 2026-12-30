/** Normalize known field modes only. Unknown fields remain invalid for tracing. */
export function fieldPosition(value:unknown):'Angle'|'Rectangle'|'ImageHeight'|undefined {
  const mode=String(value??'').trim().toLowerCase().replace(/[\s_-]+/g,'');
  if(mode==='angle'||mode==='point'||mode==='fieldangle')return 'Angle';
  if(mode==='rectangle'||mode==='heightrect'||mode==='rect'||mode==='height'||mode==='objectheight')return 'Rectangle';
  if(mode==='imageheight'||mode==='imageheigth')return 'ImageHeight';
}

// Legacy files may be normalized by the field grid after an analysis opens.
// Comparing the semantic field keeps that change out of the revision key.
// Coordinates, enabled flags and all other fields still guard against edits.
export function fieldRevisionRows(rows:unknown) {
  if(!Array.isArray(rows))return rows;
  return rows.map(row=>{
    const position=fieldPosition(row?.position);
    return position&&position!==row.position?{...row,position}:row;
  });
}
