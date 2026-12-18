import * as THREE from 'three';
import { darkBackground, rayLayer } from '../../core/layout-display';
import { readLayoutDisplay } from '../shared/layout-display';

// Keep the grid out of the optical scene, its fit bounds, ray picking and CAD exports.
// The canvas behind the transparent renderer is common to WebGL and Canvas 2D.
export function floorHeight(scene:THREE.Scene, camera:THREE.Camera) {
  let y=Infinity;
  const bounds=new THREE.Box3();
  scene.updateMatrixWorld();
  scene.traverseVisible(o=>{
    const geometry=(o as THREE.Mesh).geometry;
    if (!geometry?.attributes.position || !o.layers.test(camera.layers) ||
        rayLayer(o) || o.type.endsWith('Helper') || o.type==='Sprite') return;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (geometry.boundingBox) y=Math.min(y,bounds.copy(geometry.boundingBox).applyMatrix4(o.matrixWorld).min.y);
  });
  return Number.isFinite(y)?y:0;
}

// Grid spacing and tick marks use CSS pixels. The drawing buffer also
// includes the device pixel ratio, which would overstate the scale.
export function layoutScale(camera: THREE.Camera, width: number, gridHeight?:number) {
  const c=camera as THREE.OrthographicCamera;
  if (!c.isOrthographicCamera || !(width>0)) return null;
  const mmPerPx=Math.abs(c.right-c.left)/(c.zoom*width);
  if (!(mmPerPx>0 && Number.isFinite(mmPerPx))) return null;
  const target=Math.min(160,width*.44,gridHeight ? Math.max(32,(gridHeight-60)*.7) : Infinity)*mmPerPx;
  const base=10**Math.floor(Math.log10(target));
  const lengthMm=[1,2,5,10].map(x=>x*base)
    .reduce((a,b)=>Math.abs(b-target)<Math.abs(a-target)?b:a);
  return {lengthMm, pitchMm:lengthMm/10, widthPx:lengthMm/mmPerPx,
    label:formatRenderScaleLabelMm(lengthMm), ruler:undefined as GridRuler|undefined};
}

function formatRenderScaleLabelMm(distanceMm: number): string {
  const mm = Number(distanceMm);
  if (!Number.isFinite(mm) || mm <= 0) return 'Scale unavailable';
  if (mm >= 1000) {
    const m = mm / 1000;
    return m >= 10 ? `${Math.round(m)} m` : `${m.toFixed(1)} m`;
  }
  if (mm >= 1) {
    if (mm >= 100) return `${Math.round(mm)} mm`;
    if (mm >= 10) return `${mm.toFixed(1)} mm`;
    return `${mm.toFixed(2)} mm`;
  }
  const um = mm * 1000;
  if (um < 1) return `${Number((um*1000).toPrecision(3))} nm`;
  if (um >= 100) return `${Math.round(um)} μm`;
  if (um >= 10) return `${um.toFixed(1)} μm`;
  return `${um.toFixed(2)} μm`;
}

type GridRuler = {
  axis:string; x:number; y:number; dx:number; dy:number;
  tickX:number; tickY:number; labelX:number; labelY:number;
};

// Snap the middle tick to a visible grid point. A scale division spans one
// *world* cell along the projected axis, not the perpendicular line spacing.
function gridRuler(w:number,h:number,plane:string,origin:THREE.Vector2,
    u:THREE.Vector2,v:THREE.Vector2,pitch:number):GridRuler|undefined {
  const a=u.clone().multiplyScalar(pitch), b=v.clone().multiplyScalar(pitch);
  const det=a.cross(b);
  if (!Number.isFinite(det) || Math.abs(det)<1e-8 || w<90 || h<65) return;
  // Prefer the optical axis when it projects clearly. At the end-on
  // view use X. Swap directions if the preferred axis is foreshortened.
  const preferFirst=plane==='XY';
  const first=preferFirst ? a.length()>=.55*b.length() : b.length()<.55*a.length();
  const step=first?a:b, across=first?b:a;
  const axis=plane[first?0:1];
  const halfX=5*Math.abs(step.x), halfY=5*Math.abs(step.y);
  const desired=new THREE.Vector2(w/2,h-27-halfY);
  const relative=desired.clone().sub(origin);
  const i=Math.round(relative.cross(b)/det),j=Math.round(a.cross(relative)/det);
  let best:THREE.Vector2|undefined;
  let distance=Infinity;
  // Search adjacent intersections too. Rounding in skew coordinates can
  // put a nominally nearest tick just below the viewport.
  for (let p=-2;p<=2;p++) for (let q=-2;q<=2;q++) {
    const mid=origin.clone().addScaledVector(a,i+p).addScaledVector(b,j+q);
    if (mid.x<halfX+14 || mid.x>w-halfX-14 || mid.y<halfY+14 || mid.y>h-halfY-20) continue;
    const d=mid.distanceToSquared(desired);
    if (d<distance) {distance=d;best=mid;}
  }
  if (!best) return;
  if (step.x<0) step.negate();
  // At a very shallow viewing angle the two projected axes nearly
  // coincide. Keep the graduations distinct, with their feet on the grid.
  const tick=Math.abs(step.cross(across))<.35*step.length()*across.length()
    ? new THREE.Vector2(step.y,-step.x) : across.clone();
  if (tick.y>0 || (Math.abs(tick.y)<1e-8&&tick.x>0)) tick.negate();
  tick.normalize();
  const start=best.clone().addScaledVector(step,-5);
  return {axis,x:start.x,y:start.y,dx:step.x,dy:step.y,tickX:tick.x,tickY:tick.y,
    labelX:best.x+4*step.x*step.y/step.length(),labelY:best.y+halfY+15};
}

export function drawReferenceGrid(canvas:HTMLCanvasElement,camera:THREE.Camera,floor:number,pitch:number,
    {width:w,height:h}:DOMRectReadOnly) {
  if (!w || !h) return;
  const ratio=Math.min(3,window.devicePixelRatio||1);
  const px=Math.max(1,Math.round(w*ratio)),py=Math.max(1,Math.round(h*ratio));
  if (canvas.width!==px || canvas.height!==py) {canvas.width=px;canvas.height=py;}
  const ctx=canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(px/w,0,0,py/h,0,0);
  ctx.clearRect(0,0,w,h);
  camera.updateMatrixWorld();
  const direction=camera.getWorldDirection(new THREE.Vector3());
  // At grazing angles the floor projects to one line. Switch to the
  // nearest vertical coordinate plane, including the ±X and ±Z views.
  const plane=Math.abs(direction.y)>.16?'XZ':Math.abs(direction.x)>Math.abs(direction.z)?'YZ':'XY';
  const anchor=new THREE.Vector3(0,plane==='XZ'?floor:0,0);
  const screen=(p:THREE.Vector3)=>{
    const q=p.project(camera);
    return new THREE.Vector2(w*(1+q.x)/2,h*(1-q.y)/2);
  };
  const origin=screen(anchor.clone());
  const u=screen(anchor.clone().add(plane==='YZ'?new THREE.Vector3(0,1,0):new THREE.Vector3(1,0,0))).sub(origin);
  const v=screen(anchor.clone().add(plane==='XY'?new THREE.Vector3(0,1,0):new THREE.Vector3(0,0,1))).sub(origin);
  if (!Number.isFinite(u.length()+v.length()) || !(pitch>0)) return;
  canvas.dataset.plane=plane;
  canvas.dataset.pitchMm=String(pitch);
  canvas.dataset.floorMm=String(floor);
  const dark=darkBackground(readLayoutDisplay().background);
  ctx.strokeStyle=dark?'#cfdef4':'#65809e';
  const corners=[[0,0],[0,h],[w,0],[w,h]];
  const draw=(axis:THREE.Vector2,other:THREE.Vector2)=>{
    const l=axis.length();
    if (l<1e-10) return;
    // Normal form of the parallel projected world lines. Pan and zoom are
    // expressed in scene units and the line count is bounded at grazing angles.
    const ex=axis.x/l,ey=axis.y/l;
    const distance=Math.abs(ex*other.y-ey*other.x)*pitch;
    if (distance<2.5) return;
    const offset=(ex*origin.y-ey*origin.x)% (distance*5);
    const values=corners.map(([x,y])=>(ex*y-ey*x-offset)/distance);
    const from=Math.ceil(Math.min(...values)),to=Math.floor(Math.max(...values));
    const length=Math.hypot(w,h);
    for (const major of [false,true]) {
      ctx.lineWidth=major?1:.8;
      ctx.globalAlpha=(dark ? (major ? .34 : .18) : (major ? .29 : .15))*Math.min(1,(distance-2.5)/5);
      ctx.beginPath();
      for (let i=from;i<=to;i++) {
        if ((i%5===0)!==major) continue;
        const d=offset+i*distance;
        ctx.moveTo(-ey*d-ex*length,ex*d-ey*length);
        ctx.lineTo(-ey*d+ex*length,ex*d+ey*length);
      }
      ctx.stroke();
    }
  };
  draw(u,v);draw(v,u);
  ctx.globalAlpha=1;
  return gridRuler(w,h,plane,origin,u,v,pitch);
}
