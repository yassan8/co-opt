import * as THREE from 'three';

export type SectionAxis = 'XZ' | 'YZ';
const tolerance = 1e-6;

export function isInSection(point: {x:number;y:number;z:number}, axis: SectionAxis) {
  return Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z)
    && Math.abs(axis==='XZ'?point.y:point.x)<=tolerance;
}

/** Intersect triangles in the coordinate frame containing the section plane. */
export function sectionMesh(geometry: THREE.BufferGeometry, transform: THREE.Matrix4, axis: SectionAxis) {
  const normal = axis==='XZ'?'y':'x';
  const position=geometry.getAttribute('position');
  const index=geometry.getIndex();
  const result: THREE.Vector3[]=[];
  if(!position) return result;
  const read=(i:number)=>new THREE.Vector3().fromBufferAttribute(position,index?index.getX(i):i).applyMatrix4(transform);
  for(let i=0;i+2<(index?.count??position.count);i+=3) {
    const triangle=[read(i),read(i+1),read(i+2)];
    if(triangle.some(p=>!Number.isFinite(p.x+p.y+p.z)))continue;
    const distances=triangle.map(p=>Math.abs(p[normal])<=tolerance?0:p[normal]);
    if(distances.every(d=>d===0)||distances.every(d=>d>0)||distances.every(d=>d<0))continue;
    const hits: THREE.Vector3[]=[];
    for(let edge=0;edge<3;edge++){
      const next=(edge+1)%3;
      const a=distances[edge], b=distances[next];
      const hit=a===0?triangle[edge]:a*b<0?triangle[edge].clone().lerp(triangle[next],a/(a-b)):undefined;
      if(hit && hits.every(p=>p.distanceToSquared(hit)>tolerance*tolerance)){
        hit[normal]=0;hits.push(hit);
      }
    }
    if(hits.length===2)result.push(...hits);
  }
  return result;
}

export function sampleSurfaceSection(halfX:number, halfY:number, rectangular:boolean, sag:(x:number,y:number)=>number, transform:THREE.Matrix4, axis:SectionAxis) {
  const rings=24, azimuths=96;
  const positions:THREE.Vector3[]=[];
  const indices:number[]=[];
  for(let ring=0;ring<=rings;ring++) for(let sample=0;sample<azimuths;sample++){
    const angle=2*Math.PI*sample/azimuths;
    const x=Math.cos(angle),y=Math.sin(angle);
    const scale=(ring/rings)/(rectangular?Math.max(Math.abs(x),Math.abs(y)):1);
    const u=x*scale*halfX,v=y*scale*halfY;
    positions.push(new THREE.Vector3(u,v,sag(u,v)));
    if(ring>0){
      const a=(ring-1)*azimuths+sample,b=(ring-1)*azimuths+(sample+1)%azimuths;
      indices.push(a,b,a+azimuths,b,b+azimuths,a+azimuths);
    }
  }
  const geometry=new THREE.BufferGeometry().setFromPoints(positions).setIndex(indices);
  const result=sectionMesh(geometry,transform,axis);
  geometry.dispose();
  return result;
}

/** The source group is freshly built for this view. Hide projections and add section cuts. */
export function restrictOpticalGroupToSection(group: THREE.Group, axis: SectionAxis, projectRays = false) {
  group.updateWorldMatrix(true,true);
  const inverse=group.matrixWorld.clone().invert();
  const cuts: Array<{parent:THREE.Object3D;line:THREE.LineSegments}>=[];
  group.traverseVisible(object=>{
    if(object===group)return;
    if (object.userData.annotation) return;
    const drawable=object as THREE.Mesh|THREE.Line;
    const position=drawable.geometry?.getAttribute('position');
    if(!position){
      if((object as THREE.Sprite).isSprite)object.visible=false;
      return;
    }
    const transform=new THREE.Matrix4().multiplyMatrices(inverse,object.matrixWorld);
    const point=new THREE.Vector3();
    let coplanar=true;
    for(let i=0;i<position.count;i++){
      point.fromBufferAttribute(position,i).applyMatrix4(transform);
      if(!isInSection(point,axis)){coplanar=false;break;}
    }
    if(coplanar)return;
    if (projectRays && (object.userData.type === 'subsystemRays' || object.userData.type === 'nonSequentialRay')) {
      // These ray geometries are created for this layout. Project in section coordinates,
      // then restore the object's local frame so nested group transforms still apply once.
      const toLocal = transform.clone().invert();
      const normal = axis === 'XZ' ? 'y' : 'x';
      for (let i = 0; i < position.count; i++) {
        point.fromBufferAttribute(position, i).applyMatrix4(transform);
        point[normal] = 0;
        point.applyMatrix4(toLocal);
        position.setXYZ(i, point.x, point.y, point.z);
      }
      position.needsUpdate = true;
      drawable.geometry.computeBoundingSphere();
      drawable.geometry.computeBoundingBox();
      return;
    }
    object.visible=false;
    if(!object.parent)return;
    const points=(drawable as THREE.Mesh).isMesh ? sectionMesh(drawable.geometry,transform,axis) : [];
    if((drawable as THREE.Line).isLine){
      const index=drawable.geometry.getIndex();
      const count=index?.count??position.count;
      const step=(drawable as THREE.LineSegments).isLineSegments?2:1;
      const isLoop=(drawable as THREE.LineLoop).isLineLoop;
      const read=(i:number)=>new THREE.Vector3().fromBufferAttribute(position,index?index.getX(i):i).applyMatrix4(transform);
      for(let i=0;i+1<count || (isLoop&&i<count);i+=step) {
        const a=read(i),b=read((i+1)%count);
        if(isInSection(a,axis)&&isInSection(b,axis))points.push(a,b);
      }
    }
    if(!points.length)return;
    const parentTransform=object.parent.matrixWorld.clone().invert().multiply(group.matrixWorld);
    const material=(Array.isArray(drawable.material)?drawable.material[0]:drawable.material) as THREE.MeshBasicMaterial;
    const line=new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points.map(p=>p.applyMatrix4(parentTransform))),
      new THREE.LineBasicMaterial({color:material?.color??0x475569}));
    line.userData={...object.userData};
    cuts.push({parent:object.parent,line});
  });
  for(const {parent,line} of cuts)parent.add(line);
}

export function isSectionRay(ray: {rayPath?: {x:number;y:number;z:number}[];rayPathToTarget?: {x:number;y:number;z:number}[]}, axis: SectionAxis) {
  const path=ray.rayPath??ray.rayPathToTarget;
  return !!path && path.length>=2 && path.every(point=>point && isInSection(point,axis));
}
