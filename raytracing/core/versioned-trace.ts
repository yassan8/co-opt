import { checkSurfaceRow, newShape } from '../../src/analysis/surface-contract.mjs';
import { invokeSurfaceSync, serialize } from '../../src/analysis/surface-kernel.mjs';
import { getRustRayTracingWasmSync } from '../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';

// See rust-shared/surface_v1/packed.rs. The coefficients are not gradients
// or a fitted radial approximation. They are the original versioned shape.
const PACKED_SHAPE = 1024;
const encoder = new TextEncoder();
type Row = Record<string,any>;

export function shapeRevision(rows: Row[]) {
  return rows.some(newShape) ? serialize(rows.map(r => r?.shape ?? null)) : '';
}

// An older engine must not read the nominal radius of a new surface. Ask
// the actual kernel to validate each distinct shape, once per revision.
const validated = new WeakMap<object,Set<string>>();
export function checkAnalysisRows(rows?: Row[]) {
  if (!Array.isArray(rows)) return;
  rows.forEach((row,i)=>{
    if (!newShape(row)) return;
    checkSurfaceRow(row,i);
    const kernel = getRustRayTracingWasmSync();
    const text = serialize(row.shape);
    const known = kernel && validated.get(kernel);
    if (known?.has(text)) return;
    invokeSurfaceSync({version:1, op:'localIntersections', shape:row.shape, rays:[]},kernel);
    if (kernel) {
      const cache = known ?? new Set<string>();
      if (cache.size >= 16) cache.clear();
      cache.add(text);
      validated.set(kernel,cache);
    }
  });
}

export function packShapes(rows: Row[], meta: Int32Array, headers: Float64Array) {
  if (!rows.some(newShape)) return headers;
  checkAnalysisRows(rows);
  const shapes = rows.map(r => newShape(r) ? encoder.encode(serialize(r.shape)) : null);
  const words = shapes.reduce((n,b) => n + (b ? 1+Math.ceil(b.length/6) : 0), headers.length);
  const out = new Float64Array(words);
  out.set(headers);
  let cursor = headers.length;
  shapes.forEach((bytes,i)=>{
    if (!bytes) return;
    meta[i*4+1] = (meta[i*4+1] & ~2) | PACKED_SHAPE;
    meta[i*4+3] = cursor;
    out[cursor++] = bytes.length;
    for (let j=0;j<bytes.length;j+=6) {
      let word = 0;
      for(let k=Math.min(j+6,bytes.length)-1;k>=j;k--) word = word*256+bytes[k];
      out[cursor++] = word;
    }
  });
  return out;
}

// The classical formula uses normalized radii. Resolve the shape before
// normalizing lengths and never substitute the inactive LDE radius.
export const seidelShapeMessage = 'For new surfaces the classical Seidel solver supports exact spheres and planes. For this shape use the ray-traced aberration plots.';
export function classicalSeidelRows(rows: Row[]) {
  if (!Array.isArray(rows) || !rows.some(newShape)) return rows;
  checkAnalysisRows(rows);
  return rows.map(row => {
    if (!newShape(row)) return row;
    const {shape,...rest}=row;
    const base=shape.base;
    const zeroTerms=(d: Row)=>Array.isArray(d.terms) && d.terms.every((t: Row)=>t.a===0);
    const plain=shape.kind==='graph' && (shape.deformations??[]).every((d:Row)=>
      (d.kind==='xy' || d.kind==='radial') && zeroTerms(d));
    let c: number | undefined;
    if (plain) {
      if (base.kind==='plane') c=0;
      if (base.kind==='conic' && (base.k===0 || base.c===0)) c=base.c;
      if (base.kind==='biconic' && base.cx===base.cy && base.kx===0 && base.ky===0) c=base.cx;
      if (base.kind==='toroidalY' && base.a===base.b && base.k===0 && zeroTerms(base)) c=base.a;
    }
    if (c===undefined || !Number.isFinite(c) || (c!==0 && !Number.isFinite(1/c))) {
      throw new Error(seidelShapeMessage);
    }
    return {...rest, surfType:'Spherical', radius:c===0 ? 'INF' : 1/c};
  });
}

type Vec = {x:number,y:number,z:number};
type LocalRay = {pos:Vec,dir:Vec}|null;
const vector = ([x,y,z]:number[])=>({x,y,z});

// Mixed wavelengths, layout/debug and forward-only callers supply rays in
// local coordinates. Use exactly the same Rust intersection and its normal.
export function intersectVersioned(rows:Row[], i:number, rays:LocalRay[], forwardOnly:boolean) {
  const row=rows[i];
  checkSurfaceRow(row,i);
  const launch = rays.map(r => {
    if (!r) return null;
    const v=[r.pos.x,r.pos.y,r.pos.z,r.dir.x,r.dir.y,r.dir.z];
    return v.every(Number.isFinite) ? v : null;
  });
  const radius=Number(row.__cooptActualSemidia ?? row.semidia);
  const previous=Number(rows[i-1]?.thickness);
  // Rust evaluates the signed first-sag limit per origin, as it does
  // for the packed trace. A single global negative limit can pick a
  // crossing behind a ray that starts far from the first surface.
  const sequence={
    precedingMm:i<=1 ? null : Number.isFinite(previous) ? previous : 0,
    semiDiameterMm:Number.isFinite(radius) ? radius : null,
  };
  const {result}=invokeSurfaceSync({version:1,op:'localIntersections',shape:row.shape,
    ...(forwardOnly ? {minDistanceMm:-1e-9} : {sequence}),rays:launch},getRustRayTracingWasmSync());
  return result.hits.map((h:number[][]|null) => h && ({...vector(h[0]),localNormal:vector(h[1])}));
}
