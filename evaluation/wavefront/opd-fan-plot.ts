import { aberrationSheet } from '../aberrations/aberration-sheet';
import { OpticsChart } from '../../src/shared/optics-chart';
import { getRustRayTracingWasmSync } from '../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';

export interface OpdFanSeries {
    fieldIndex: number;
    fieldLabel: string;
    wavelengthUm: number;
    wavelengthLabel: string;
    chiefRayOpdWaves?: number;
    tangentialPoints: Array<{ pupilCoordinate: number; opdWaves: number | null }>;
    sagittalPoints: Array<{ pupilCoordinate: number; opdWaves: number | null }>;
}

export interface OpdFanData {
    backend: string;
    referenceMode?: string;
    opdDisplayMode?: string;
    series: OpdFanSeries[];
}

export function extractOpdFanSections(
    displayOpdGrid: Array<Array<number | null>>,
    entrancePupilCoordinateXGrid?: Array<Array<number | null>>,
    entrancePupilCoordinateYGrid?: Array<Array<number | null>>,
    usedObjectX = 0,
    usedObjectY = 0,
): Pick<OpdFanSeries, 'tangentialPoints' | 'sagittalPoints'> {
    const gridSize = displayOpdGrid.length;
    if (gridSize < 3 || gridSize % 2 === 0 || displayOpdGrid.some((row) => !Array.isArray(row) || row.length !== gridSize)) {
        throw new Error('OPD Fan requires a square odd-sized OPD grid.');
    }

    const center = Math.floor(gridSize / 2);
    const normalizedCoordinate = (index: number) => 1 - (2 * index) / (gridSize - 1);
    const hasPhysicalCoordinates = [entrancePupilCoordinateXGrid, entrancePupilCoordinateYGrid].every((grid) =>
        Array.isArray(grid)
        && grid.length === gridSize
        && grid.every((row) => Array.isArray(row) && row.length === gridSize),
    );
    const tangentialPoints: OpdFanSeries['tangentialPoints'] = [];
    const sagittalPoints: OpdFanSeries['sagittalPoints'] = [];
    let finiteTangentialCount = 0;
    let finiteSagittalCount = 0;

    const sections = getRustRayTracingWasmSync()?.opd_fan_sections;
    if (hasPhysicalCoordinates && sections) {
        const xyo = new Float64Array(gridSize * gridSize * 3);
        let index = 0;
        for (let r = 0; r < gridSize; r++) {
            for (let c = 0; c < gridSize; c++) {
                xyo[index++] = entrancePupilCoordinateXGrid![r][c] ?? NaN;
                xyo[index++] = entrancePupilCoordinateYGrid![r][c] ?? NaN;
                xyo[index++] = displayOpdGrid[r][c] ?? NaN;
            }
        }
        const result = sections(xyo, gridSize, usedObjectX, usedObjectY);
        if (result.length) {
            for (let j = 1; j < result.length; j += 2) {
                const points = j < 1 + 2 * result[0] ? tangentialPoints : sagittalPoints;
                points.push({ pupilCoordinate: result[j], opdWaves: Number.isFinite(result[j + 1]) ? result[j + 1] : null });
            }
            return { tangentialPoints, sagittalPoints };
        }
    } else if (hasPhysicalCoordinates) {
        const samples: Array<{ x: number; y: number; opd: number }> = [];
        for (let row = 0; row < gridSize; row++) {
            for (let column = 0; column < gridSize; column++) {
                const rawX = entrancePupilCoordinateXGrid?.[row]?.[column];
                const rawY = entrancePupilCoordinateYGrid?.[row]?.[column];
                const rawOpd = displayOpdGrid?.[row]?.[column];
                if (rawX === null || rawX === undefined || rawY === null || rawY === undefined || rawOpd === null || rawOpd === undefined) {
                    continue;
                }
                const x = -Number(rawX);
                const y = Number(rawY);
                const opd = Number(rawOpd);
                if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(opd)) {
                    samples.push({ x, y, opd });
                }
            }
        }
        if (samples.length > 0) {
            const fieldX = -Number(usedObjectX);
            const fieldY = Number(usedObjectY);
            const fieldMagnitude = Math.hypot(fieldX, fieldY);
            const tangentialUnit = fieldMagnitude > 1.0e-12
                ? { x: fieldX / fieldMagnitude, y: fieldY / fieldMagnitude }
                : { x: 0, y: 1 };
            const sagittalUnit = { x: -tangentialUnit.y, y: tangentialUnit.x };
            const nominalStep = 2 / Math.max(1, gridSize - 1);
            const bandHalfWidth = Math.max(nominalStep * 0.30, 0.005);
            const maxAxisGap = Math.max(nominalStep * 1.75, 0.04);
            const axisSamples = samples.map((sample) => {
                const tangentialCoordinate = sample.x * tangentialUnit.x + sample.y * tangentialUnit.y;
                const sagittalCoordinate = sample.x * sagittalUnit.x + sample.y * sagittalUnit.y;
                return {
                    tangentialCoordinate,
                    sagittalCoordinate,
                    tangentialOffAxis: sagittalCoordinate,
                    sagittalOffAxis: tangentialCoordinate,
                    opd: sample.opd,
                };
            });
            const buildSectionPoints = (
                axis: 'tangential' | 'sagittal',
            ): Array<{ pupilCoordinate: number; opdWaves: number | null }> => {
                const coordinateKeyScale = 1 / Math.max(nominalStep * 0.5, 1.0e-4);
                const buckets = new Map<number, { axisCoordinate: number; opd: number; offAxisDistance: number }>();
                for (const sample of axisSamples) {
                    const axisCoordinate = axis === 'tangential' ? sample.tangentialCoordinate : sample.sagittalCoordinate;
                    const offAxisDistance = Math.abs(axis === 'tangential' ? sample.tangentialOffAxis : sample.sagittalOffAxis);
                    if (!Number.isFinite(axisCoordinate) || offAxisDistance > bandHalfWidth) continue;
                    const bucketKey = Math.round(axisCoordinate * coordinateKeyScale);
                    const previous = buckets.get(bucketKey);
                    if (!previous || offAxisDistance < previous.offAxisDistance) {
                        buckets.set(bucketKey, { axisCoordinate, opd: sample.opd, offAxisDistance });
                    }
                }
                const sortedPoints = [...buckets.values()]
                    .map((bucket) => ({ pupilCoordinate: bucket.axisCoordinate, opdWaves: bucket.opd }))
                    .filter((point) => Number.isFinite(point.pupilCoordinate) && Number.isFinite(point.opdWaves))
                    .sort((a, b) => a.pupilCoordinate - b.pupilCoordinate);
                const separatedPoints: Array<{ pupilCoordinate: number; opdWaves: number | null }> = [];
                for (const point of sortedPoints) {
                    const previous = separatedPoints.length > 0 ? separatedPoints[separatedPoints.length - 1] : null;
                    if (
                        previous
                        && previous.opdWaves !== null
                        && Math.abs(point.pupilCoordinate - previous.pupilCoordinate) > maxAxisGap
                    ) {
                        separatedPoints.push({
                            pupilCoordinate: (previous.pupilCoordinate + point.pupilCoordinate) / 2,
                            opdWaves: null,
                        });
                    }
                    separatedPoints.push(point);
                }
                return separatedPoints;
            };
            tangentialPoints.push(...buildSectionPoints('tangential'));
            sagittalPoints.push(...buildSectionPoints('sagittal'));
            finiteTangentialCount = tangentialPoints.filter((point) => point.opdWaves !== null).length;
            finiteSagittalCount = sagittalPoints.filter((point) => point.opdWaves !== null).length;
            if (finiteTangentialCount > 0 && finiteSagittalCount > 0) {
                return { tangentialPoints, sagittalPoints };
            }
            tangentialPoints.length = 0;
            sagittalPoints.length = 0;
            finiteTangentialCount = 0;
            finiteSagittalCount = 0;
        }
    }

    for (let index = 0; index < gridSize; index++) {
        const physicalTangentialCoordinate = Number(entrancePupilCoordinateYGrid?.[index]?.[center]);
        const physicalSagittalCoordinate = -Number(entrancePupilCoordinateXGrid?.[center]?.[index]);
        const tangentialPupilCoordinate = hasPhysicalCoordinates && Number.isFinite(physicalTangentialCoordinate)
            ? physicalTangentialCoordinate
            : -normalizedCoordinate(index);
        const sagittalPupilCoordinate = hasPhysicalCoordinates && Number.isFinite(physicalSagittalCoordinate)
            ? physicalSagittalCoordinate
            : normalizedCoordinate(index);
        const tangentialValue = displayOpdGrid[index]?.[center];
        const sagittalValue = displayOpdGrid[center]?.[index];
        const tangentialOpd = Number(tangentialValue);
        const sagittalOpd = Number(sagittalValue);
        const finiteTangentialOpd = tangentialValue !== null && tangentialValue !== undefined && Number.isFinite(tangentialOpd) ? tangentialOpd : null;
        const finiteSagittalOpd = sagittalValue !== null && sagittalValue !== undefined && Number.isFinite(sagittalOpd) ? sagittalOpd : null;
        if (finiteTangentialOpd !== null) finiteTangentialCount += 1;
        if (finiteSagittalOpd !== null) finiteSagittalCount += 1;
        tangentialPoints.push({ pupilCoordinate: tangentialPupilCoordinate, opdWaves: finiteTangentialOpd });
        sagittalPoints.push({ pupilCoordinate: sagittalPupilCoordinate, opdWaves: finiteSagittalOpd });
    }

    if (finiteTangentialCount === 0 || finiteSagittalCount === 0) {
        throw new Error('The OPD grid contains no finite central pupil sections.');
    }
    return { tangentialPoints, sagittalPoints };
}

export function plotOpdFan(containerTarget: string | HTMLElement, data: OpdFanData, options: any = {}): void {
    const container = typeof containerTarget === 'string' ? document.getElementById(containerTarget) : containerTarget;
    if (!container) throw new Error('OPD Fan plot container was not found.');
    if (!Array.isArray(data?.series) || data.series.length === 0) throw new Error('No OPD Fan series were available to plot.');

    const limit = Math.abs(Number(options.aberrationScaleWaves));
    if (!Number.isFinite(limit) || limit <= 0) throw new Error('Aberration scale must be greater than zero.');
    const sheet = aberrationSheet({opd:data.series, limit, objectRows: options.objectRows});
    void OpticsChart!.render(container,sheet.traces,sheet.layout);
}
