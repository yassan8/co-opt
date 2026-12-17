import * as THREE from 'three';
import { rayLayer } from '../../core/layout-display';
import { readLayoutDisplay } from '../shared/layout-display';
import { readDarkMode } from '../shared/appearance';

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

function spacing(world:number) {
  const base=Math.pow(10,Math.floor(Math.log10(world)));
  return base*([1,2,5,10].find(n=>n*base>=world)??10);
}

export function drawReferenceGrid(canvas:HTMLCanvasElement,camera:THREE.Camera,floor:number) {
  const w=canvas.clientWidth,h=canvas.clientHeight;
  if (!w || !h) return;
  const ratio=Math.min(3,window.devicePixelRatio||1);
  const px=Math.round(w*ratio),py=Math.round(h*ratio);
  if (canvas.width!==px || canvas.height!==py) {canvas.width=px;canvas.height=py;}
  const ctx=canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(px/w,0,0,py/h,0,0);
  ctx.clearRect(0,0,w,h);
  camera.updateMatrixWorld();
  const direction=camera.getWorldDirection(new THREE.Vector3());
  const plane=Math.abs(direction.x)>.999999?'YZ':Math.abs(direction.z)>.999999?'XY':'XZ';
  const anchor=new THREE.Vector3(0,plane==='XZ'?floor:0,0);
  const screen=(p:THREE.Vector3)=>{
    const q=p.project(camera);
    return new THREE.Vector2(w*(1+q.x)/2,h*(1-q.y)/2);
  };
  const origin=screen(anchor.clone());
  const u=screen(anchor.clone().add(plane==='YZ'?new THREE.Vector3(0,1,0):new THREE.Vector3(1,0,0))).sub(origin);
  const v=screen(anchor.clone().add(plane==='XY'?new THREE.Vector3(0,1,0):new THREE.Vector3(0,0,1))).sub(origin);
  const largest=Math.max(u.length(),v.length());
  if (!(largest>0 && Number.isFinite(largest))) return;
  const pitch=spacing(16/largest);
  canvas.dataset.plane=plane;
  canvas.dataset.pitchMm=String(pitch);
  canvas.dataset.floorMm=String(floor);
  const tint=readLayoutDisplay().background;
  const dark=tint ? [1,3,5].reduce((sum,i,j)=>sum+[.213,.715,.072][j]*parseInt(tint.slice(i,i+2),16),0)<126 : readDarkMode();
  ctx.strokeStyle=dark?'#b3c9e4':'#65809e';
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
      ctx.globalAlpha=(major ? .29 : .15)*Math.min(1,(distance-2.5)/5);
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
}
