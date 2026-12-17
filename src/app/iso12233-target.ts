// Original square test scene for ISO 12233-style visual resolution and e-SFR.
// No bitmaps or externally linked fonts. A line width is half a line pair.
import { CALIBRATED_CAMERA_TARGET_SPEC as levels } from './calibrated-camera-resolution-target.ts';

export const ISO_EDGE_TILT_DEG = 5;
const ph = 2000;
const n = (x:number) => Number(x.toFixed(4));
const gray = (x:number) => `rgb(${x},${x},${x})`;
const light = gray(levels.edgeLightSrgbByte);
const dark = gray(levels.edgeDarkSrgbByte);

function star() {
  const at = (k:number) => `${n(Math.cos(k*Math.PI/4))} ${n(Math.sin(k*Math.PI/4))}`;
  const sectors = [0,2,4,6].map(i=>`M0 0 L${at(i)} A1 1 0 0 1 ${at(i+1)}Z`).join('');
  return `<g id="edge" transform="rotate(${ISO_EDGE_TILT_DEG})">
    <circle r="1" fill="${light}"/><path fill="${dark}" d="${sectors}"/></g>`;
}

// The analytic boundary of line i is y = i * PH / (a + b*x).
// Geometric subdivision and cubic Hermite tangents retain the fine tip at zoom.
function boundary(index:number,start:number,length:number,reverse=false) {
  const factor = ph * index / start;
  const knots = Array.from({length:33},(_,k)=>Math.pow(10,k/32));
  if(reverse) knots.reverse();
  const x=(t:number)=>n(length*(t-1)/9);
  let d=`${reverse?'L':'M'}${x(knots[0])} ${n(factor/knots[0])}`;
  for(let i=1;i<knots.length;i++){
    const a=knots[i-1], b=knots[i], h=(b-a)/3;
    d+=`C${x(a+h)} ${n(factor/a*(1-h/a))} ${x(b-h)} ${n(factor/b*(1+h/b))} ${x(b)} ${n(factor/b)}`;
  }
  return d;
}

function wedge(id:string,start:number,length:number) {
  const d=[-4,-2,0,2,4].map(i=>boundary(i-.5,start,length)+boundary(i+.5,start,length,true)+'Z').join('');
  return `<path id="${id}" d="${d}"/>`;
}

function ruler(x:number, y:number, rotate:number, sign:number, start:number) {
  const length=720;
  const labels=[1,2,4,6,8,10].map(i=>{
    const a=length*(i-1)/9, b=sign*(4.5*ph/(i*start)+8);
    return `<path d="M${a} ${b}v${sign*12}" fill="none" stroke="#222" stroke-width="2"/>
      <text transform="translate(${a} ${b+sign*35}) rotate(${-rotate})" y="7">${start*i}</text>`;
  }).join('');
  return `<g transform="translate(${x} ${y}) rotate(${rotate})" data-lw-ph="${start}-${10*start}">
    <use xlink:href="#w${start}"/>${labels}</g>`;
}

export function iso12233TargetSvg() {
  const parts:string[]=[];
  for(const y of [274,1000,1726]) for(const x of [274,1000,1726]){
    const r=x===1000&&y===1000?356:152;
    parts.push(`<use data-target="slanted-star" transform="translate(${x} ${y}) scale(${r})" xlink:href="#edge"/>`);
  }
  for(const [x,y,angle] of [[458,458,45],[1542,458,135],[1542,1542,225],[458,1542,315]]){
    parts.push(`<use data-lw-ph="200-2000" transform="translate(${x} ${y}) rotate(${angle})" xlink:href="#diagonal"/>`);
  }
  for(const x of [70,1930]) for(const y of [70,1930]){
    parts.push(`<g transform="translate(${x} ${y})"><circle r="27"/><circle r="15" fill="white"/><circle r="6"/></g>`);
  }
  for(let k=0;k<=10;k++) {
    const v=Math.round(255*k/10);
    parts.push(`<rect x="${560+80*k}" y="1905" width="80" height="56" fill="${gray(v)}"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
    viewBox="0 0 2000 2000" width="240mm" height="240mm" data-scene="iso-12233"
    data-tilt-deg="${ISO_EDGE_TILT_DEG}" data-linear-contrast="${n(levels.edgeLinearContrast)}">
    <title>co-opt · ISO 12233 study target</title>
    <desc>Independent simulation target. Four-cycle slanted stars at 5 degrees, hyperbolic wedges in LW/PH, diagonal wedges 200 to 2000 LW/PH. Not a certified test chart.</desc>
    <defs>${star()}${wedge('w100',100,720)}${wedge('w200',200,720)}${wedge('diagonal',200,312)}</defs>
    <rect width="2000" height="2000" fill="#f5f5f5"/>
    <rect x="16" y="16" width="1968" height="1968" fill="none" stroke="#222" stroke-width="4"/>
    <g font-family="Arial, sans-serif" font-size="21" text-anchor="middle" fill="#111">
      <text x="1000" y="78" font-size="32" font-weight="600" letter-spacing="2">CO-OPT   /   ISO 12233   ·   e-SFR</text>
      <text x="262" y="82">5°   /   4 : 1</text><text x="1738" y="82">LW/PH</text>
      ${parts.join('')}
      ${ruler(640,538,0,-1,100)}${ruler(640,1462,0,1,200)}
      ${ruler(538,640,90,1,100)}${ruler(1462,640,90,-1,200)}
      <rect x="560" y="1905" width="880" height="56" fill="none" stroke="#444"/>
      <text x="300" y="1940">0</text><text x="1700" y="1940">255</text>
    </g>
  </svg>`;
}
