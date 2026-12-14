// Generate local OpTaliX data files. No OS automation, uploads or license operations.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cases, shapes } from './coopt.mjs';
import { hexapolarPupil, spotRadii } from '../../src/analysis/normalized-rays.mjs';

// OpTaliX uses the plane normal to the chief direction. Project Y from the
// optical-axis-normal pupil. All four samples have zero X field.
const projectedY = (field, py) => py * Math.cos(field * Math.PI / 180);
export const signature = createHash('sha256').update(JSON.stringify([cases, shapes, 'fixed-image-projected-y-v1'])).digest('hex').slice(0, 16);
const quote = s => {
  if (!/^[A-Za-z0-9_ .:\/\\-]+$/.test(s) || s.length > 149) throw Error('Use a short ASCII directory without metacharacters');
  return "'" + s + "'";
};
const degrees = (c, h) => Number((h * Math.max(...c.fields)).toFixed(10));
const fields = c => [...new Set([...c.fields, ...cases.realRaysHyPxPy.map(([h]) => degrees(c, h))])].sort((x,y) => x-y);
const fnum = (c, angle) => 'F' + (1 + fields(c).indexOf(angle));
const print = (key, ...expr) => "PRINT 'format A," + expr.map(() => '1X,F24.14').join(',') + "' '" + key + "' " + expr.join(' ');
const float = v => Math.abs(v) < 1e-14 ? '0' : String(Number(v.toPrecision(15)));
const pair = (c, fw, x, y) => ['X','Y'].map(code => '[' + code + ' SI ' + fw + ' ' + float(x) + ' ' + float(y) + ']');

const primary = JSON.parse(readFileSync(new URL('primary.json',import.meta.url),'utf8'));
export const primarySignature = createHash('sha256').update(JSON.stringify(primary)).digest('hex').slice(0,16);

function primaryReport(id,c,fringe) {
  const last = Math.max(...c.fields), f = fnum(c,last), w = 'W'+(c.primary+1);
  const { focusDelta: h, frequenciesLpMm } = primary;
  const lines = ["PRINT 'PRIMARY_"+primarySignature+"'", print('DISY', '[DISY '+f+']')];
  for (const [i,[x,y]] of [[0,-h],[0,h],[-h,0],[h,0]].entries()) {
    const pupil = ' SI '+w+' '+f+' '+float(x)+' '+float(projectedY(last,y))+']';
    const axis = i < 2 ? 'Y' : 'X';
    for (const name of [axis,'Z','C'+axis,'CZ']) {
      lines.push(print('EDGE'+i+'_'+name, '['+name+pupil));
    }
  }
  c.fields.forEach((angle, i) => {
    const fw = fnum(c,angle)+' '+w;
    lines.push(print('WAV'+i, '[WAV '+fw+']'));
    for (const freq of frequenciesLpMm[id]) {
      lines.push('MFR '+freq, 'MFRF '+freq, 'MFRD '+freq,
        print('MTFT'+i+'_'+freq, '[MTFT '+fw+']'),
        print('MTFS'+i+'_'+freq, '[MTFS '+fw+']'));
    }
  });
  if (fringe) lines.push('ZWACT C1..36 1', 'ZRN WAV '+f);
  return lines;
}

function model(id, c, path) {
  const { shape, imageRadius } = shapes[id];
  const a = ['VERS 12.70', 'FILE ' + path, 'REM 1 co-opt 710 ' + id, 'NRD 128 128', 'RAIM 0', 'PIM 0',
    c.epd ? 'EPD ' + c.epd : 'FNO ' + c.fno, 'WL ' + c.waves.join(' '),
    'WTW ' + c.waves.map(() => 100).join(' '), 'REF ' + (1 + c.primary),
    'FTYP 1', 'NFLD ' + fields(c).length, ...fields(c).map((f, i) => 'FLD ' + (i+1) + ' 0 ' + f + ' 100 1 254'),
    'SUR 0', '  SUT S', '  CUY 0', '  THI 1.0E20'];
  for (const [i,[r,t,k,indices]] of shape.entries()) {
    const mirror = c.glasses[i] === 'mirror';
    a.push('SUR ' + (i+1), mirror ? '  SUT AM' : '  SUT S', '  CUY ' + (r ? 1/r : 0), '  THI ' + t);
    if (i+1 === c.stop) a.push('  STO');
    if (k) a.push('  ASP ' + k + ' 0 0 0 0 0 0');
    if (c.glasses[i].includes('/')) a.push('  PRI ' + indices.join(' '));
  }
  a.push('SUR ' + (shape.length+1), '  SUT S', '  CUY ' + (imageRadius ? 1/imageRadius : 0), '  THI 0');
  return a;
}

export function prepare(dir, smoke = false, fringe = false) {
  const base = resolve(dir);
  quote(base);
  mkdirSync(base, { recursive: true });
  const put = (filename, lines) => writeFileSync(filename, lines.join('\r\n') + '\r\n', { encoding: 'ascii', flag: 'wx' });
  const run = [];
  for (const [id,c] of Object.entries(cases.systems)) {
    const lens = join(base, id+'.otx'), out = join(base,id+'.txt');
    put(lens, model(id,c,lens));
    run.push('RES ' + quote(lens), 'RAIM ENP', 'PIM N', 'DEL VIG', 'OUT FIL ' + quote(out),
      "PRINT 'BEGIN_" + id + '_' + signature + "'", 'LIS CNF','LIS IND', print('GAP', '[THI S' + shapes[id].shape.length + ']'),
      ...['EFL','EPD','SEP','APD','SAP','FNO','BFL','SH2'].map(k => print(k, '[' + k + ']')));
    for (let i=0;i<c.glasses.length;i++) if (c.glasses[i].includes('/')) {
      c.waves.forEach((_,j) => run.push(print('I'+i+'_'+j,'[IND S'+(i+1)+' W'+(j+1)+']')));
    }
    cases.realRaysHyPxPy.forEach(([h, x, y], i) => {
      const fw = 'W' + (c.primary+1) + ' ' + fnum(c, degrees(c,h));
      const xy = pair(c,fw,x,projectedY(degrees(c,h),y));
      run.push(print('R'+i,...xy), print('D'+i,...xy.map(e=>e.replace('[','[C'))));
    });
    if (smoke) {
      const angle = Math.max(...c.fields);
      const fw = 'W' + (1+c.primary) + ' ' + fnum(c,angle);
      const xy = pair(c, fw, 0, 1);
      run.push(print('TEST', ...xy),print('TESTD',...xy.map(e=>e.replace('[','[C'))), 'RSI ' + fw + ' 0 1');
    }
    if (!smoke) {
      run.push('THO');
      const grid = hexapolarPupil(cases.spot.rings);
      c.fields.forEach((a,fi) => c.waves.forEach((_,wi) => {
        const fw = 'W'+(wi+1)+' '+fnum(c,a);
        grid.forEach(([x,y],j) => {
          const [ex,ey] = pair(c,fw,x,projectedY(a,y));
          const id = fi + '_' + wi + '_' + j;
          run.push(print('X'+id,ex), print('Y'+id,ey));
        });
      }));
    }
    if (!smoke) run.push(...primaryReport(id,c,fringe));
    run.push("PRINT 'END_" + id + "'", 'OUT T');
  }
  put(join(base,'compare.mac'), run);
  console.log('RUN ' + quote(join(base,'compare.mac')));
}

// Require every requested value, with unambiguous geometry and private glass
// identities, before accepting a local text listing as an independent run.
export function parseOutput(id, text) {
  const c = cases.systems[id], shape = shapes[id].shape;
  const rows = new Map();
  if (!text.includes('BEGIN_' + id + '_' + signature) || !text.trim().endsWith('END_' + id)
      || /(?:error|invalid|overflow|unknown command)/i.test(text.replace(/Fit Error (?:RMS|PV)/gi,''))) throw Error(id + ': wrong or incomplete run');
  for (const line of text.split(/\r?\n/)) {
    const [k, ...values] = line.trim().split(/\s+/);
    if (!/^(?:GAP|EFL|EPD|SEP|APD|SAP|FNO|BFL|SH2|SUM|DISY|EDGE[0-3]_C?[XYZ]|WAV\d+|MTF[TS]\d+_\d+|[RD]\d+|I\d+_\d+|[XY]\d+_\d+_\d+)$/.test(k)) continue;
    if (rows.has(k)) throw Error('Duplicate result: ' + k);
    rows.set(k, values.map(Number));
  }
  const read = (key,n=1) => {
    const value = rows.get(key);
    if (value?.length !== n || !value.every(Number.isFinite)) throw Error(id + ': invalid or missing ' + key);
    return n === 1 ? value[0] : value;
  };
  const gap = read('GAP');
  if (Math.abs(gap - shape.at(-1)[1]) > 1e-9) throw Error(id + ': image changed');
  for (const [i,g] of c.glasses.entries()) if (g.includes('/')) {
    shape[i][3].forEach((index,wi) => {
      if (Math.abs(index - read('I'+i+'_'+wi)) > 1e-12) throw Error(id + ': glass differs');
    });
  }
  const fno = read('FNO'), d = read('EPD');
  const first = [read('EFL'), d, read('SEP'), read('APD'), read('SAP')-gap, fno,
    read('BFL')-gap, read('SH2')-gap, -d/2 * Math.tan(Math.max(...c.fields)*Math.PI/180)];
  const rays = cases.realRaysHyPxPy.map((_,i) => [...read('R'+i,2), ...read('D'+i,2)]);
  const clear = ([x,y]) => d/2*Math.hypot(x,y) >= (c.obscurationRadius ?? 0);
  const transmitted = cases.realRaysHyPxPy.map(([,x,y])=>clear([x,y]));
  const grid = hexapolarPupil(cases.spot.rings);
  const primarySpots = [];
  const spots = c.fields.flatMap((field,fi) => c.waves.map((wl,wi) => {
    const hits = grid.map((_,j) => ['X','Y'].map(axis => read(axis+fi+'_'+wi+'_'+j)));
    const chief = ['X','Y'].map(axis => read(axis+fi+'_'+c.primary+'_0'));
    primarySpots.push([field,wl,...spotRadii(hits,grid.map(clear),chief)]);
    return [field,wl,...spotRadii(hits,grid.map(clear))];
  }));
  // THO reports transverse third-order coefficients in the image plane.
  // In air at infinity S = f/#. The axial color displacement is longitudinal.
  const tho = read('SUM',7);
  const seidel = tho.slice(0,5).map(x => x/fno);
  if (c.waves.length > 1) seidel.push(tho[5]*2*fno,tho[6]);
  if (!text.includes('PRIMARY_' + primarySignature)) throw Error(id + ': missing primary conditions');
  const para = (i,axis) => {
    const k = 'EDGE'+i+'_';
    return [read(k+axis), read(k+'Z'), read(k+'C'+axis)/read(k+'CZ')];
  };
  const shift = (i,axis) => {
    const [a,z1,u] = para(i,axis), [b,z2,v] = para(i+1,axis);
    return (b-a+v*(z1-z2))/(u-v);
  };
  const full = Math.max(...c.fields);
  const ideal = first[0]*first[4]/(first[4]-first[6])*Math.tan(full*Math.PI/180);
  const centre = cases.realRaysHyPxPy.findIndex(([h,x,y])=>h===1 && x===0 && y===0);
  const edge = [100*(rays[centre][1]/ideal-1),shift(0,'Y'),shift(2,'X')];
  const wave = c.fields.map((_,i)=>read('WAV'+i));
  const mtf = c.fields.flatMap((f,i)=>primary.frequenciesLpMm[id].map(freq=>
    [f,freq,read('MTFT'+i+'_'+freq),read('MTFS'+i+'_'+freq)]));
  // OpTaliX's own diffraction tools sample a differently defined 128×128
  // pupil. Keep these numbers for investigation, never for a parity pass.
  const native = { wave, mtf, disy: read('DISY'), grid:128 };
  if (/Fringe Zernike Polynomial Fit/i.test(text)) {
    const header = text.match(/Fringe Zernike Polynomial Fit of Wavefront at Field\s+(\d+),\s+Colour\s+(\d+)/i);
    if (!header || +header[1] !== fields(c).length || +header[2] !== c.primary+1) throw Error(id+': incorrect fit');
    const part = text.slice(header.index).split('Wavefront RMS')[0];
    const series = [...part.matchAll(/^\s*(\d+)\s+-?\d+\.\d+\s+(-?\d+\.\d+)\s+/gm)];
    if (series.length !== 36 || series.some((m,i)=>+m[1]!==i+1)) throw Error(id+': incomplete Fringe 36');
    native.fringe = series.map(m => +m[2]);
  }
  return { first, rays, transmitted, spots, primarySpots, seidel, tho, edge, native };
}

export function importResults(dir, version) {
  if (!/^\d+\.\d+(\.\d+)?$/.test(version ?? '')) throw Error('Enter the actual OpTaliX version');
  const systems = {}, hashes = {};
  for (const id of Object.keys(cases.systems)) {
    const data = readFileSync(join(dir,id.toUpperCase()+'.TXT'));
    hashes[id] = createHash('sha256').update(data).digest('hex');
    systems[id] = parseOutput(id,data.toString('latin1'));
  }
  return { optalix: version, signature, primarySignature, hashes, systems };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (!process.argv[2]) throw Error('Expected a fresh output directory');
  if (process.argv[2] === '--import') {
    const data = importResults(process.argv[3],process.argv[4]);
    writeFileSync(process.argv[5], JSON.stringify(data, null, 2)+'\n',{ flag:'wx' });
    console.log(Object.keys(data.systems), 'OpTaliX', data.optalix, data.signature);
  } else prepare(process.argv[2], process.argv.includes('--smoke'), process.argv.includes('--fringe'));
}
