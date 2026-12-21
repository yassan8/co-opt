import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {files} from './optics-digest.mjs';
import {Slsqp, initSync} from '../../rust-wasm/pkg/surface_origins.js';

const text = f => readFileSync(f,'utf8').replaceAll('\r\n','\n');

test('SLSQP source, Web, Desktop and standalone WASM retain both upstream grants', () => {
  const license = readFileSync('rust-wasm/src/slsqp/LICENSE','utf8');
  // jacobwilliams/slsqp, e28b14fc48189fd4fce5f359327164fca55b52be, LICENSE
  assert.equal(createHash('sha256').update(license).digest('hex'),
    'ec67e3b03b5f2b786bd4719327e948fe2842fca32b3907376ae97e432ba781ea');
  const source = text('rust-wasm/src/slsqp/NOTICE');
  assert.match(source, /Original version copyright 1991: Dieter Kraft, FHM\./);
  const complete = source + '\n' + license;
  assert.ok(text('public/legal/third-party.txt').includes(complete));
  assert.ok(files.includes('LICENSE-SLSQP.txt'), 'The CI restore step must copy the license');
  for (const prefix of ['', 'public/']) {
    const pkg = prefix + 'rust-wasm/pkg/';
    assert.equal(readFileSync(pkg + 'LICENSE-SLSQP.txt','utf8'), complete);
    assert.ok(JSON.parse(text(pkg + 'package.json')).files.includes('LICENSE-SLSQP.txt'));
  }
});

const wasm = readFileSync('rust-wasm/pkg/surface_origins_bg.wasm');
initSync({module:wasm});

// Drive the same public protocol used by both optical front ends. Only
// mode -2 advances the center from which the next derivative is measured.
function solve({start, bounds, equalities, measure, limit=150, label}) {
  const n = start.length;
  let center = Float64Array.from(start);
  const solver = new Slsqp(center,Float64Array.from(bounds),new Float64Array(n).fill(1),
    equalities,limit,1e-11);
  const widths = [];
  try {
    let sample = Float64Array.from(measure(center));
    for (let call=0; call<20000; call++) {
      const reply = solver.advance(sample);
      const [mode,,accepted] = reply;
      const point = reply.subarray(7);
      assert.equal(point.length,n,label);
      assert.ok(point.every((v,i) => bounds[2*i]<=v && v<=bounds[2*i+1]),label);
      if (mode===-1 || mode===1) {
        if (mode===-1 && point[0]!==center[0]) widths[accepted] ??= Math.abs(point[0]-center[0]);
        sample = Float64Array.from(measure(point));
      } else if (mode===-2) {
        center = point;
        sample = new Float64Array(0);
      } else {
        assert.equal(mode,0,label);
        return {point,values:measure(point),widths};
      }
    }
    assert.fail('Too many reverse communication requests for '+label);
  } finally {
    solver.free();
  }
}

test('packaged SLSQP solves HS71 with a nonlinear equality, inequality and active bound', () => {
  assert.ok(wasm.equals(readFileSync('public/rust-wasm/pkg/surface_origins_bg.wasm')));
  const {point,values:[objective,equality,inequality]} = solve({
    label:'HS71',start:[1,5,5,1],bounds:[1,5,1,5,1,5,1,5],equalities:1,limit:100,
    measure:([x,y,z,w]) => [x*w*(x+y+z)+z,x*x+y*y+z*z+w*w-40,x*y*z*w-25],
  });
  assert.ok(Math.abs(objective-17.014017289)<2e-7);
  assert.ok(Math.abs(equality)<1e-7 && Math.abs(inequality)<1e-7 && Math.abs(point[0]-1)<1e-7);
});

test('packaged SLSQP narrows the stencil only after two stalled searches', () => {
  for (const [jump,needsShorterStep] of [[1e-3,false],[3e-5,true]]) {
    const {point,widths} = solve({
      label:'jump '+jump,start:[0,0],bounds:[-2,2,-1,1],equalities:0,limit:30,
      measure:([x,y]) => [(x+1)**2+(x< -1e-6?jump:0),y-0.05],
    });
    assert.ok(Math.abs(point[0]+1)<1e-6 && point[1]>=0.05-1e-10);
    assert.ok(widths.length>=3 && widths[0]>1e-6 && widths[1]>1e-6);
    assert.equal(widths[2]<1e-7,needsShorterStep);
  }
});

test('280 bounded quadratic programs with known KKT solutions', () => {
  // The same problems as the independent Fortran comparison. They need
  // no reference library, saved optics or network access in CI.
  let seed = 20261221;
  const random = () => {
    seed = (Math.imul(1664525,seed)+1013904223)>>>0;
    return seed/4294967296;
  };
  const vector = (n,fn) => Array.from({length:n},(_,i)=>fn(i));
  const dot = (a,b) => a.reduce((s,x,i)=>s+x*b[i],0);
  const difference = (a,b) => a.map((v,i)=>v-b[i]);
  for (const n of [1,2,3,5,8,12,20]) {
    for (let k=0; k<40; k++) {
      const label = 'n='+n+' case='+k;
      const start = vector(n,()=>4*random()-2);
      const target = vector(n,()=>1.6*random()-0.8);
      const equalities = k%(n+1);
      const active = k%2 ? Math.ceil((n-equalities)/2) : 0;
      const axes = [];
      for (let j=0; j<n; j++) {
        let a = vector(n,()=>random()-0.5);
        for (const q of axes) {
          const projection = dot(q,a);
          a = difference(a,q.map(x=>x*projection));
        }
        const length = Math.hypot(...a);
        assert.ok(length>1e-10,label);
        axes.push(a.map(x=>x/length));
      }
      // Positive definite diagonal, arbitrary equality multipliers and
      // positive multipliers for active inequalities. At target the KKT
      // conditions hold, so the unique minimum is exactly 1.
      const w = vector(n,()=>0.7+2*random());
      const dual = vector(equalities+active,i=>i<equalities ? 2*random()-1 : 0.1+random());
      const g = vector(n,j=>dual.reduce((s,v,i)=>s+v*axes[i][j],0));
      const {point,values:[cost,...rows]} = solve({
        label,start,equalities,bounds:start.flatMap(()=>[-2,2]),
        measure(x) {
          const u = difference(x,target);
          const objective = 1+dot(g,u)+u.reduce((s,z,i)=>s+0.5*w[i]*z*z,0);
          return [objective,...axes.map((d,i)=>dot(d,u)+(i<dual.length ? 0 : 0.3))];
        },
      });
      assert.ok(Math.hypot(...difference(point,target))<4e-5,label);
      assert.ok(Math.abs(cost-1)<2e-8,label);
      assert.ok(rows.every((v,i)=>(i<equalities ? Math.abs(v) : -v)<1e-8),label);
    }
  }
});
