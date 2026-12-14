import { requirementWasm, usedRequirementKernel, rustMtf } from '../rust-wasm/ts/requirement-kernels';
import { getRefractiveIndex } from '../raytracing/core/ray-paraxial.ts';
import { preloadRustRayTracingWasm } from '../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';
export type MtfModel = 'diffraction' | 'geometric';
export type SpectralLine = {
    wavelength: number;
    weight: number;
};
type Row = Record<string, any>;
export interface TransferRequest {
    rows: Row[];
    source: Row[];
    field: Row;
    spectrum: SpectralLine[];
    frequencies: number[];
    model: MtfModel;
    sampling: number;
    defocus?: number;
}
interface Axis {
    real: number[];
    imag: number[];
    ideal: number[];
}
interface MonoTransfer {
    axes: Axis[];
    chief: number[];
    direction: number[];
    solvedAngle?: number[];
}
export function mtfSpectrum(source: Row[], choice: number | 'all'): SpectralLine[] {
    if (choice !== 'all') {
        if (!(Number.isFinite(choice) && choice > 0))
            throw new Error('Invalid MTF wavelength');
        return [{ wavelength: choice, weight: 1 }];
    }
    const unique = new Map<number, number>();
    for (const row of source) {
        const wavelength = Number(row.wavelength ?? row.Wavelength);
        const w = row.weight ?? row.Weight;
        const weight = w == null || w === '' ? 1 : Number(w);
        if (Number.isFinite(wavelength) && wavelength > 0 && Number.isFinite(weight) && weight > 0)
            unique.set(wavelength, (unique.get(wavelength) ?? 0) + weight);
    }
    if (!unique.size)
        throw new Error('MTF requires at least one positive spectral weight');
    return Array.from(unique, ([wavelength, weight]) => ({ wavelength, weight }));
}
// Shift each complex OTF from its own chief image point to the same detector coordinates.
export function combineTransfer(parts: MonoTransfer[], lines: SpectralLine[], frequencies: number[]) {
    const run = requirementWasm()?.requirement_transfer;
    const n = frequencies.length;
    if (run && n && parts.length === lines.length && parts.length) {
        const stride = 5 + n*6;
        const data = new Float64Array(parts.length * stride);
        parts.forEach((part,j) => {
            let k = j * stride;
            data.set([lines[j].weight, part.chief[0], part.chief[1], part.direction[0], part.direction[1]], k);
            k += 5;
            for (const axis of part.axes) for (let i=0; i<n; i++) {
                data[k++] = axis.real[i]; data[k++] = axis.imag[i]; data[k++] = axis.ideal[i];
            }
        });
        const out = run(data, Float64Array.from(frequencies));
        if (out.length !== 4*n) throw new Error('Invalid spectral transfer samples');
        usedRequirementKernel('transfer');
        return [0, 1].map(axis => ({
            mtf: frequencies.map((_, i) => out[2*(axis*n+i)]),
            ideal: frequencies.map((_, i) => out[2*(axis*n+i)+1]),
        }));
    }
    const weight = lines.reduce((sum, line) => sum + line.weight, 0);
    const origin = parts[0].chief;
    return [0, 1].map(axisIndex => {
        const real = frequencies.map(() => 0), imag = real.slice(), ideal = real.slice();
        for (const [j, part] of parts.entries()) {
            const [x, y] = part.direction;
            const direction = axisIndex === 0 ? [x, y] : [-y, x];
            const delta = direction[0] * (part.chief[0] - origin[0]) + direction[1] * (part.chief[1] - origin[1]);
            const a = part.axes[axisIndex], w = lines[j].weight / weight;
            frequencies.forEach((f, i) => {
                const phase = -2 * Math.PI * f * delta, c = Math.cos(phase), s = Math.sin(phase);
                real[i] += w * (a.real[i] * c - a.imag[i] * s);
                imag[i] += w * (a.real[i] * s + a.imag[i] * c);
                ideal[i] += w * a.ideal[i];
            });
        }
        return { mtf: real.map((re, i) => Math.min(1, Math.hypot(re, imag[i]))), ideal };
    });
}
export async function evaluateTransfer(request: TransferRequest) {
    const wasm = await preloadRustRayTracingWasm();
    if (!wasm?.run_native_opd_map_wasm_json)
        throw new Error('co-opt ray tracing is unavailable');
    return evaluateTransferWithTracer(request, wasm.run_native_opd_map_wasm_json);
}
// Aim the reference-wavelength chief at the requested point on the nominal
// image plane. Keep that object fixed for every wavelength and focus position.
function fieldForImageHeight(target: number[], infinite: boolean, traceChief: (field: Row) => number[]): Row {
    const fieldAt = (x: number, y: number) => ({
        position: infinite ? 'Angle' : 'Rectangle', xHeightAngle: x, yHeightAngle: y,
    });
    let x = 0, y = 0;
    let hit = traceChief(fieldAt(x, y));
    for (let iteration = 0; iteration < 16; iteration++) {
        const dx = target[0] - hit[0], dy = target[1] - hit[1];
        const error = Math.hypot(dx, dy);
        if (error < 1e-6)
            return fieldAt(x, y);
        const step = 0.001;
        const hx = traceChief(fieldAt(x + step, y)), hy = traceChief(fieldAt(x, y + step));
        const a = (hx[0] - hit[0]) / step, b = (hy[0] - hit[0]) / step;
        const c = (hx[1] - hit[1]) / step, d = (hy[1] - hit[1]) / step;
        const determinant = a * d - b * c;
        if (Math.abs(determinant) < 1e-12)
            break;
        const moveX = (d * dx - b * dy) / determinant;
        const moveY = (a * dy - c * dx) / determinant;
        let accepted = false;
        for (let scale = 1; scale >= 1 / 64; scale /= 2) {
            const nextX = x + scale * moveX, nextY = y + scale * moveY;
            let next: number[];
            try {
                next = traceChief(fieldAt(nextX, nextY));
            }
            catch {
                continue;
            } // A full Newton step can leave the transmitted field.
            if (Math.hypot(target[0] - next[0], target[1] - next[1]) >= error)
                continue;
            x = nextX;
            y = nextY;
            hit = next;
            accepted = true;
            break;
        }
        if (!accepted)
            break;
    }
    throw new Error('Could not aim the reference-wavelength chief at the requested image height');
}
export function evaluateTransferWithTracer(request: TransferRequest, trace: (request: string) => any) {
    const { rows, source, spectrum, frequencies, model } = request;
    if (!spectrum.length || spectrum.some(line => !(line.weight > 0 && Number.isFinite(line.weight))))
        throw new Error('Invalid MTF spectrum');
    const image = rows.findIndex(r => String(r['object type'] ?? r.object ?? '').toLowerCase() === 'image');
    const surface = image > 0 ? image : rows.length - 1;
    if (surface < 1)
        throw new Error('MTF requires an image surface');
    const field = request.field;
    const x = Number(field.xHeightAngle ?? field.x ?? field.xHeight ?? 0);
    const y = Number(field.yHeightAngle ?? field.y ?? field.yHeight ?? field.angle ?? 0);
    const length = Math.hypot(x, y);
    const direction = length > 0 ? [x / length, y / length] : [1, 0];
    const n = Math.max(17, Math.floor(request.sampling));
    const run = (wavelength: number, fieldRow: Row, defocus: number, aimOnly = false) => {
        const opticalSystemRows = rows.map((r, i) => ({
            ...r, __cooptResolvedRindex: getRefractiveIndex(r, wavelength),
            ...(defocus && i === surface - 1 ? { thickness: Number(r.thickness) + defocus } : {}),
        }));
        const tracedField = /rect|height/i.test(String(fieldRow.position))
            ? { ...fieldRow, xHeight: fieldRow.xHeightAngle ?? fieldRow.xHeight ?? fieldRow.x ?? 0,
                yHeight: fieldRow.yHeightAngle ?? fieldRow.yHeight ?? fieldRow.y ?? 0 }
            : fieldRow;
        const part: MonoTransfer = trace(JSON.stringify({ opticalSystemRows, sourceRows: source, objectRows: [tracedField],
            objectIndex: 0, surfaceIndex: surface, gridSize: aimOnly ? 17 : n, wavelengthUm: wavelength,
            aimPupilSamplesToStop: true, pupilSamplingMode: 'stop', resolveImageHeightChiefRayInRuntime: true,
            pupilTransfer: { method: aimOnly ? 'geometric' : model, frequencies: aimOnly ? [0] : frequencies, direction,
                ...(aimOnly ? { chiefOnly: true } : {}) } }));
        if (aimOnly) {
            if (part?.chief?.length !== 2 || !part.chief.every(Number.isFinite))
                throw new Error('No finite chief image point for MTF');
            return part;
        }
        if (!Array.isArray(part?.axes) || part.axes.length !== 2)
            throw new Error('WASM does not support physical pupil transfer');
        return part;
    };
    let commonField = field;
    if (String(field.position ?? field.object).toLowerCase() === 'imageheight') {
        const primaryRow = source.find(r => r.primary === true || String(r.primary).toLowerCase().includes('primary'));
        const primary = Number((primaryRow ?? source[0])?.wavelength ?? spectrum[0].wavelength);
        const infinite = /inf|∞/i.test(String(rows[0]?.thickness));
        commonField = fieldForImageHeight([x, y], infinite, f => run(primary, f, 0, true).chief);
    }
    const parts = spectrum.map(line => run(line.wavelength, commonField, request.defocus ?? 0));
    const [tangential, sagittal] = combineTransfer(parts, spectrum, frequencies);
    return { frequencies, tangential, sagittal, chief: parts[0].chief };
}
export function operandTransferRequest(operand: Row, rows: Row[], source: Row[], fields: Row[], primary: number, samplingOverride?: number): TransferRequest {
    const token = String(operand.param3 ?? '').toLowerCase();
    const model = token === 'geometric' || token.startsWith('geometric-') ? 'geometric' : 'diffraction';
    const all = String(operand.param1).toUpperCase() === 'ALL_WEIGHTED';
    const field = fields[Math.max(0, Math.floor(Number(operand.param2) || 1) - 1)];
    if (!field)
        throw new Error('Unknown MTF object row');
    const frequency = operand.param4 == null || operand.param4 === '' ? 10 : Number(operand.param4);
    const sampling = samplingOverride || Number(operand.param5) || 32;
    return { rows, source, field, model, sampling, spectrum: mtfSpectrum(source, all ? 'all' : primary), frequencies: [frequency] };
}
export function operandMtfValue(operand: Row, m: number, s: number) {
    const type = String(operand.operand).toUpperCase() === 'MTF' ? String(operand.param3 ?? '').toUpperCase().replace(/^GEOMETRIC-/, '') : String(operand.operand).toUpperCase();
    const rust = rustMtf(type, m, s);
    if (rust !== null) return rust;
    return type === 'MTFT' ? m : type === 'MTFS' ? s : (s + m) / 2;
}
