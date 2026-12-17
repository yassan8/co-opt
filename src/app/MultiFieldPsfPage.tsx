import {mapRamp,type MapRamp} from '../shared/map-palette';
import {useMapPalette} from '../shared/use-map-palette';
import { AnalysisRunButton } from './AnalysisRunButton';
import { AnalysisOptions } from './AnalysisOptions';
import { ExecutionPanel } from './ExecutionPanel';
import { computationFailed, currentExecution } from '../shared/execution';
import { preloadRustRayTracingWasm } from '../../rust-wasm/ts/raytracing/rust-raytracing-wasm.ts';
import { recordAnalysisResult } from '../shared/analysis-result';
import { uiText, analysisChoice } from '../shared/ui-language';
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { PSFPlotter } from '../../evaluation/psf/psf-plot.ts';
import {
  ANALYSIS_PUPIL_SAMPLING_OPTIONS,
  usePupilSampling,
  AnalysisGridSamplingField,
} from './AnalysisGridSamplingField';
import { ProgressBar } from './PsfAnalysisPage';
import {
  buildWavelengthEntries, buildWavelengthOptions, createCancelToken, getBestHost,
  getPrimaryWavelength, getRows, throwIfCancelled, type CancelToken, type SelectOption,
} from './psf-input';
import { computePsfSpectrum, describePsfSpectrum, mixPsfSpectrum } from './psf-spectrum-model';
export { applyImagePlaneDefocus } from './psf-input';
import {
  MULTI_FIELD_PSF_GRID_PRESETS,
  buildMultiFieldPsfGrid,
  circularImageRadiusMm,
  buildMultiFieldPsfObjectRow,
  resolveMultiFieldPsfRange,
  getMultiFieldPsfFieldAzimuthDeg,
  getMultiFieldPsfLocalToGlobalRotationDeg,
  prepareMultiFieldPsfImage,
  rotateMultiFieldPsfImageCartesian,
  type MultiFieldPsfGridPoint,
  type MultiFieldPsfImage,
  type FieldPsfRaster,
  commonPsfSpanUm, fieldPsfPixels,
  fieldPsfBounds,
  type MultiFieldPsfPositionMode,
  type MultiFieldPsfShape,
} from './multi-field-psf-model';

export type ColorMode = 'pseudo' | 'true' | 'false';
export type OpdMode = 'raw' | 'pistonTiltRemoved' | 'pistonTiltDefocusRemoved';
export type ZeroPadMode = 'none' | 'auto' | '128' | '256' | '512' | '1024';

type MultiFieldPsfTile = MultiFieldPsfGridPoint & {
  status: 'outside' | 'pending' | 'computing' | 'done' | 'error' | 'cancelled';
  image?: FieldPsfRaster;
  metrics?: any;
  backend?: string;
  fieldAzimuthDeg?: number;
  imageRotationDeg?: number;
  error?: string;
};

export type FieldPsfComputeOptions = {
  host: any;
  opticalRows: any[];
  sourceRows: any[];
  fieldObjectRow: any;
  wavelengthValue: string;
  samplingSize: number;
  zeroPad: ZeroPadMode;
  colorMode: ColorMode;
  opdMode: OpdMode;
  logScale: boolean;
  token: CancelToken;
  onProgress: (percent: number, message: string) => void;
  includeComplexField?: boolean;
  defocusMm?: number;
};

export type FieldPsfComputeResult = {
  image: MultiFieldPsfImage;
  metrics: any;
  backend: string;
  method: 'coherent-fft' | 'hybrid-geometric';
  diagnostic?: string;
  geometricSampling?: {
    mode: 'line' | 'area';
    rayCount: number;
    effectiveSpacingUm: number;
    axis: { x: number; y: number };
  };
  psfData: number[][];
  trueColorData: null | { red: Float32Array[]; green: Float32Array[]; blue: Float32Array[] };
  pixelSizeUm: number;
  wavelengthCount: number;
  spectrum: ReturnType<typeof describePsfSpectrum>;
  spectralComponents: Array<{
    wavelengthUm: number;
    weight: number;
    psfData: number[][];
    pixelSizeUm: number;
    method: 'coherent-fft' | 'hybrid-geometric';
    geometricSpanUm?: { x: number; y: number };
    geometricSampling?: {
      mode: 'line' | 'area';
      rayCount: number;
      effectiveSpacingUm: number;
      axis: { x: number; y: number };
    };
    fieldReal?: number[][];
    fieldImag?: number[][];
  }>;
};



function formatMetric(value: unknown, digits = 3): string {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric.toFixed(digits) : '—';
}


function spanLabel(spanUm: number) {
  return spanUm >= 1000 ? Number((spanUm / 1000).toPrecision(5)) + ' mm' : Number(spanUm.toPrecision(5)) + ' µm';
}

// The mosaic and detail both use the same physical square. Keep offsets
// within the PSF intact; never center or zoom to the intensity peak.
function drawFieldPsf(
  context: CanvasRenderingContext2D, source: HTMLCanvasElement,
  image: FieldPsfRaster, spanUm: number, left: number, top: number, side: number,ramp:MapRamp,
) {
  if (!(spanUm > 0 && image.pixelSizeUm > 0)) return;
  if (source.width !== image.width) source.width = image.width;
  if (source.height !== image.height) source.height = image.height;
  const pixels=fieldPsfPixels(image,ramp);
  source.getContext('2d')?.putImageData(new ImageData(pixels, image.width, image.height), 0, 0);
  const bounds = fieldPsfBounds(image, spanUm, side);
  context.fillStyle = '#000';
  context.fillRect(left, top, side, side);
  context.drawImage(source, left + bounds.x, top + bounds.y, bounds.width, bounds.height);
}

function PsfCanvas({ image, spanUm }: { image: FieldPsfRaster; spanUm: number }) {
  const ramp=mapRamp(useMapPalette(),'intensity');
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const side = Math.max(768, image.width, image.height);
    canvas.width = canvas.height = side;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.imageSmoothingQuality = 'high';
    drawFieldPsf(context, document.createElement('canvas'), image, spanUm, 0, 0, side,ramp);
  }, [image, spanUm, ramp]);
  return <canvas ref={ref} className="multi-field-psf-dialog__canvas" role="img"
    aria-label={uiText("Selected field PSF")} data-span-um={spanUm} />;
}

// Allocate a complete cell even at the edge. Draw and hit-test using the
// grid from this run, independent of edits to the next run's settings.
function getMosaicGeometry(width: number, height: number, tiles: MultiFieldPsfTile[]) {
  const last = tiles[tiles.length - 1];
  const dx = width / (last.column + 1);
  const dy = height / (last.row + 1);
  return { dx, dy, spotSize: Math.min(dx, dy) * 0.86 };
}

function PsfMosaicCanvas({
  tiles,
  spanUm,
  unit,
  onSelect,
}: {
  tiles: MultiFieldPsfTile[];
  spanUm: number;
  unit: string;
  onSelect: (key: string) => void;
}) {
  const ramp=mapRamp(useMapPalette(),'intensity');
  const last = tiles[tiles.length - 1];
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return undefined;
    let frame = 0;
    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, rect.width);
      const height = Math.max(1, rect.height);
      const dpr = Math.max(1, Math.min(2, Number(window.devicePixelRatio) || 1));
      const pixelWidth = Math.max(1, Math.round(width * dpr));
      const pixelHeight = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      const context = canvas.getContext('2d');
      if (!context) return;
      context.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
      context.fillStyle = '#020617';
      context.fillRect(0, 0, width, height);
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';

      const { dx, dy, spotSize } = getMosaicGeometry(width, height, tiles);
      const source = document.createElement('canvas');
      tiles.forEach((tile) => {
        if (!tile.inside) return;
        const centerX = (tile.column + 0.5) * dx;
        const centerY = (tile.row + 0.5) * dy;
        if (tile.status === 'done' && tile.image) {
          drawFieldPsf(context, source, tile.image, spanUm,
            centerX - spotSize / 2, centerY - spotSize / 2, spotSize,ramp);
        } else {
          context.beginPath();
          context.arc(centerX, centerY, Math.max(1, spotSize * 0.035), 0, Math.PI * 2);
          context.fillStyle = tile.status === 'computing' ? '#60a5fa' : tile.status === 'error' ? '#fb7185' : '#334155';
          context.fill();
        }
      });
    };
    const scheduleDraw = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(draw);
    };
    scheduleDraw();
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleDraw) : null;
    resizeObserver?.observe(canvas);
    window.addEventListener('resize', scheduleDraw);
    return () => {
      window.cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', scheduleDraw);
    };
  }, [spanUm, tiles, ramp]);

  const handleClick = useCallback((event: ReactMouseEvent<HTMLCanvasElement>) => {
    const canvas = ref.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const { dx, dy, spotSize } = getMosaicGeometry(rect.width, rect.height, tiles);
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const column = Math.floor(x / dx);
    const row = Math.floor(y / dy);
    const tile = tiles[row * (last.column + 1) + column];
    if (tile?.status === 'done' && tile.column === column &&
        Math.abs(x - (column + 0.5) * dx) <= spotSize / 2 &&
        Math.abs(y - (row + 0.5) * dy) <= spotSize / 2) onSelect(tile.key);
  }, [last.column, onSelect, tiles]);

  return (
    <canvas
      ref={ref}
      className="multi-field-psf-mosaic"
      role="img"
      data-span-um={spanUm || undefined}
      aria-label={`PSF mosaic over ${last.row + 1} by ${last.column + 1} field grid in ${unit}`}
      title={uiText("All field PSFs in global image coordinates. Click a PSF to inspect it.")}
      onClick={handleClick}
    />
  );
}

export async function computeFieldPsf(options: FieldPsfComputeOptions): Promise<FieldPsfComputeResult> {
  const {
    host,
    opticalRows,
    sourceRows,
    fieldObjectRow,
    wavelengthValue,
    samplingSize,
    zeroPad,
    colorMode,
    opdMode,
    logScale,
    token,
    onProgress,
    includeComplexField = false,
    defocusMm = 0,
  } = options;
  const primary = getPrimaryWavelength(host, sourceRows);
  const wavelengthEntries = buildWavelengthEntries(wavelengthValue, sourceRows, primary);
  const selectedSamplingSize = Math.max(32, Math.min(4096, Math.floor(Number(samplingSize) || 32)));
  const requestedZeroPad = zeroPad === 'none'
    ? selectedSamplingSize
    : zeroPad === 'auto'
      ? 0
      : Number(zeroPad);
  const autoFftSize = Math.min(1024, Math.max(selectedSamplingSize, selectedSamplingSize * 2));
  const fftSize = !requestedZeroPad ? autoFftSize : Math.max(selectedSamplingSize, requestedZeroPad);
  const results = await computePsfSpectrum({
    opticalRows, fieldObjectRow, wavelengthEntries, selectedSamplingSize, fftSize,
    opdMode, token, onProgress, includeComplexField, defocusMm,
  });
  throwIfCancelled(token);
  const {first, targetPitch, accumulator, trueColorAccumulator, metrics} = mixPsfSpectrum(results, colorMode);
  const image = prepareMultiFieldPsfImage(accumulator, trueColorAccumulator, colorMode, logScale);
  if (!image) throw new Error('PSF image conversion failed.');
  onProgress(100, 'Done');
  return {
    image,
    metrics,
    backend: first.backend,
    method: first.method,
    diagnostic: first.diagnostic,
    geometricSampling: first.geometricSampling,
    psfData: accumulator,
    trueColorData: trueColorAccumulator,
    pixelSizeUm: Number.isFinite(targetPitch) && targetPitch > 0 ? targetPitch : 1,
    wavelengthCount: results.length,
    spectrum: describePsfSpectrum(results),
    spectralComponents: results.map((result) => ({
      wavelengthUm: Number(result.wavelength),
      weight: Number(result.weight),
      psfData: result.psfData,
      pixelSizeUm: Number(result.scale?.pixelSizeUm),
      method: result.method,
      geometricSpanUm: result.geometricSpanUm,
      geometricSampling: result.geometricSampling,
      fieldReal: result.fieldReal,
      fieldImag: result.fieldImag,
    })),
  };
}

export function MultiFieldPsfPage() {
  const cancelRef = useRef<CancelToken | null>(null);
  const [fieldDefinition, setFieldDefinition] = useState(() => resolveMultiFieldPsfRange([]));
  const [wavelengthOptions, setWavelengthOptions] = useState<SelectOption[]>([{ value: 'all', label: 'All' }]);
  const [wavelength, setWavelength] = useState('all');
  const [gridPreset, setGridPreset] = useState('5');
  const [customRows, setCustomRows] = useState(5);
  const [customColumns, setCustomColumns] = useState(5);
  const [imageRadius, setImageRadius] = useState<number | null>(null);
  const { maxX, maxY } = fieldDefinition;
  const [shape, setShape] = useState<MultiFieldPsfShape>('rectangle');
  const [samplingSize, setSamplingSize] = usePupilSampling(32);
  const [zeroPad, setZeroPad] = useState<ZeroPadMode>('none');
  const [colorMode, setColorMode] = useState<ColorMode>('true');
  const [opdMode, setOpdMode] = useState<OpdMode>('raw');
  const [logScale, setLogScale] = useState(false);
  const [tiles, setTiles] = useState<MultiFieldPsfTile[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [progressText, setProgressText] = useState('');
  const [error, setError] = useState('');

  const rows = gridPreset === 'custom' ? customRows : Number(gridPreset);
  const columns = gridPreset === 'custom' ? customColumns : Number(gridPreset);
  const gridPoints = useMemo(() => buildMultiFieldPsfGrid({ rows, columns, maxX, maxY, shape }), [columns, maxX, maxY, rows, shape]);
  const activePointCount = gridPoints.filter((point) => point.inside).length;
  const beyondImage = fieldDefinition.mode === 'imageheight' && imageRadius !== null
    ? gridPoints.filter(p => p.inside && Math.hypot(p.x,p.y) > imageRadius + 1e-9).length : 0;
  const sourceCount = Math.max(1, wavelengthOptions.filter((option) => option.value !== 'all').length);
  const spectralJobCount = activePointCount * (wavelength === 'all' ? sourceCount : 1);

  const refreshOptions = useCallback(() => {
    const host = getBestHost();
    const objectRows = getRows(host, 'object');
    const sourceRows = getRows(host, 'source');
    setImageRadius(circularImageRadiusMm(getRows(host, 'optical')));
    if (objectRows.length) setFieldDefinition(current => resolveMultiFieldPsfRange(objectRows, current));
    const options = buildWavelengthOptions(host, sourceRows);
    setWavelengthOptions(options);
    setWavelength((current) => options.some((option) => option.value === current) ? current : 'all');
  }, []);

  useEffect(() => {
    refreshOptions();
    window.addEventListener('focus', refreshOptions);
    window.addEventListener('coopt:main-ready', refreshOptions);
    return () => {
      window.removeEventListener('focus', refreshOptions);
      window.removeEventListener('coopt:main-ready', refreshOptions);
    };
  }, [refreshOptions]);

  useEffect(() => () => {
    const token = cancelRef.current;
    if (token && !token.aborted) token.abort('Analysis window closed');
  }, []);

  const updateTile = useCallback((key: string, patch: Partial<MultiFieldPsfTile>) => {
    setTiles((current) => current.map((tile) => tile.key === key ? { ...tile, ...patch } : tile));
  }, []);

  const run = useCallback(async () => {
    if (busy || activePointCount <= 0) return;
    const token = createCancelToken();
    cancelRef.current = token;
    setBusy(true);
    setProgress(0);
    setProgressText('Preparing field grid...');
    setError('');
    setSelectedKey(null);
    setTiles([]);

    try {
      await preloadRustRayTracingWasm();
      const host = getBestHost();
      const opticalRows = getRows(host, 'optical');
      setImageRadius(circularImageRadiusMm(opticalRows));
      const objectRows = getRows(host, 'object');
      const sourceRows = getRows(host, 'source');
      if (!opticalRows.length) throw new Error('No optical system data.');
      if (!objectRows.length) throw new Error('No object data.');
      // A command may arrive before the initial React effects commit. Resolve
      // the grid and its units together from the rows used for this trace.
      const range = resolveMultiFieldPsfRange(objectRows, fieldDefinition);
      const points = range === fieldDefinition ? gridPoints : buildMultiFieldPsfGrid({
        rows, columns, shape, maxX: range.maxX, maxY: range.maxY,
      });
      if (range !== fieldDefinition) setFieldDefinition(range);
      setTiles(points.map(point => ({ ...point, status: point.inside ? 'pending' : 'outside' })));
      const activePoints = points.filter(point => point.inside);
      let failures = 0;
      for (let index = 0; index < activePoints.length; index += 1) {
        throwIfCancelled(token);
        const point = activePoints[index];
        const fieldObjectRow = buildMultiFieldPsfObjectRow(objectRows, point, range.mode);
        updateTile(point.key, { status: 'computing' });
        try {
          const result = await computeFieldPsf({
            host,
            opticalRows,
            sourceRows,
            fieldObjectRow,
            wavelengthValue: wavelength,
            samplingSize,
            zeroPad,
            colorMode,
            opdMode,
            logScale,
            token,
            onProgress: (fieldPercent, message) => {
              const totalPercent = ((index + fieldPercent / 100) / activePoints.length) * 100;
              setProgress(totalPercent);
              setProgressText(`Field ${index + 1}/${activePoints.length} · ${message}`);
            },
          });
          const fieldAzimuthDeg = getMultiFieldPsfFieldAzimuthDeg(point, range.mode);
          const imageRotationDeg = getMultiFieldPsfLocalToGlobalRotationDeg(point, range.mode);
          recordAnalysisResult('field-psf', { point, fieldMode:range.mode, fieldUnit:range.unit, metrics:result.metrics, psf:result.psfData, pixelSizeUm:result.pixelSizeUm, fieldAzimuthDeg, imageRotationDeg, backend:result.backend, spectrum:result.spectrum });
          updateTile(point.key, {
            status: 'done',
            // Do not retain all FP64 spectral grids in the mosaic.
            metrics: result.metrics,
            backend: result.backend,
            image: {
              ...rotateMultiFieldPsfImageCartesian(result.image, imageRotationDeg),
              pixelSizeUm: result.pixelSizeUm,
              intensityMap:colorMode==='pseudo',
            },
            fieldAzimuthDeg,
            imageRotationDeg,
          });
        } catch (caught: any) {
          if (token.aborted || caught?.code === 'CANCELLED') throw caught;
          failures += 1;
          recordAnalysisResult('field-psf-error', {point,error:String(caught?.message || caught)});
          updateTile(point.key, { status: 'error', error: String(caught?.message || caught || 'PSF failed') });
        }
        setProgress(((index + 1) / activePoints.length) * 100);
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }
      if (failures) currentExecution()?.mark(failures === activePoints.length ? 'failed' : 'partial');
      setProgress(100);
      setProgressText(failures > 0 ? `Done · ${failures} field${failures === 1 ? '' : 's'} unavailable` : 'Done');
    } catch (caught: any) {
      computationFailed(caught);
      const message = String(caught?.message || caught || 'Multi-Field PSF failed');
      if (token.aborted || caught?.code === 'CANCELLED' || message.toLowerCase().includes('cancel')) {
        setTiles(current => current.map(tile =>
          tile.status === 'computing' || tile.status === 'pending' ? {...tile, status:'cancelled'} : tile));
        setProgressText('Cancelled');
      } else {
        setError(message);
        setProgressText('Failed');
      }
    } finally {
      cancelRef.current = null;
      setBusy(false);
    }
  }, [activePointCount, busy, colorMode, fieldDefinition, gridPoints, rows, columns, shape, logScale, opdMode, samplingSize, updateTile, wavelength, zeroPad]);

  const spanUm = useMemo(() => commonPsfSpanUm(tiles), [tiles]);
  const scaleText = uiText("Common PSF width") + ' ' + spanLabel(spanUm);
  const selectedTile = selectedKey ? tiles.find((tile) => tile.key === selectedKey && tile.status === 'done') : null;
  const completedCount = tiles.filter((tile) => tile.status === 'done').length;
  const failedCount = tiles.filter((tile) => tile.status === 'error').length;

  return (
    <div className="analysis-window-page multi-field-psf-page" data-analysis-kind="multi-field-psf">
      <div className="analysis-window-commandbar multi-field-psf-commandbar">
        <label className="analysis-window-field"><span>{uiText("Field Grid")}</span><select value={gridPreset} onChange={(event) => setGridPreset(event.target.value)}>{MULTI_FIELD_PSF_GRID_PRESETS.map((size) => <option key={size} value={size}>{size}×{size}</option>)}<option value="custom">{uiText("Custom")}</option></select></label>
        {gridPreset === 'custom' ? <>
          <label className="analysis-window-field"><span>{uiText("Rows")}</span><input type="number" min={1} max={31} value={customRows} onChange={(event) => setCustomRows(Math.max(1, Math.min(31, Number(event.target.value) || 1)))} /></label>
          <label className="analysis-window-field"><span>{uiText("Columns")}</span><input type="number" min={1} max={31} value={customColumns} onChange={(event) => setCustomColumns(Math.max(1, Math.min(31, Number(event.target.value) || 1)))} /></label>
        </> : null}
        <label className="analysis-window-field"><span>{uiText("Color")}</span><select value={colorMode} onChange={(event) => setColorMode(event.target.value as ColorMode)}><option value="true">{uiText("True color")}</option><option value="pseudo">{uiText("Pseudo color")}</option><option value="false">{uiText("False color (UV/IR)")}</option></select></label>
        <AnalysisOptions className="multi-field-psf-options">
          <label className="analysis-window-field"><span>{uiText("Wavelength")}</span><select value={wavelength} onChange={(event) => setWavelength(event.target.value)}>{wavelengthOptions.map((option) => <option key={option.value} value={option.value}>{analysisChoice(option.label)}</option>)}</select></label>
          <label className="analysis-window-field"><span>{uiText("Field shape")}</span><select value={shape} onChange={(event) => setShape(event.target.value as MultiFieldPsfShape)}><option value="ellipse">{uiText("Ellipse")}</option><option value="rectangle">{uiText("Rectangle")}</option></select></label>
          <label className="analysis-window-field"><span>{uiText("Half width X (")}{uiText(fieldDefinition.unit)})</span><input type="number" min={0} step="any" value={maxX} onChange={(event) => setFieldDefinition({ ...fieldDefinition, maxX: Math.max(0, Number(event.target.value) || 0) })} /></label>
          <label className="analysis-window-field"><span>{uiText("Half height Y (")}{uiText(fieldDefinition.unit)})</span><input type="number" min={0} step="any" value={maxY} onChange={(event) => setFieldDefinition({ ...fieldDefinition, maxY: Math.max(0, Number(event.target.value) || 0) })} /></label>
          <AnalysisGridSamplingField value={samplingSize} options={ANALYSIS_PUPIL_SAMPLING_OPTIONS} onValueChange={(value) => setSamplingSize(Number(value))} title={uiText("Ray-traced OPD grid size for each field")} />
          <label className="analysis-window-field"><span>{uiText("Zero pad")}</span><select value={zeroPad} onChange={(event) => setZeroPad(event.target.value as ZeroPadMode)}><option value="none">{uiText("None")}</option><option value="auto">{uiText("Auto 2x")}</option><option value="128">128</option><option value="256">256</option><option value="512">512</option><option value="1024">1024</option></select></label>
          <label className="analysis-window-field"><span>{uiText("Wavefront")}</span><select value={opdMode} onChange={(event) => setOpdMode(event.target.value as OpdMode)}><option value="raw">{uiText("Preserve P/T (Raw)")}</option><option value="pistonTiltRemoved">{uiText("Remove P/T")}</option><option value="pistonTiltDefocusRemoved">{uiText("Remove P/T/D")}</option></select></label>
          <label className="analysis-window-toggle"><input type="checkbox" checked={logScale} onChange={(event) => setLogScale(event.target.checked)} />{uiText("Log scale")}</label>
        </AnalysisOptions>
        <AnalysisRunButton busy={busy} run={run} disabled={activePointCount <= 0}
          title={uiText("Calculate the PSF at every field-grid point")}
          stop={() => cancelRef.current?.abort('Cancelled by user')} />
      </div>
      <ExecutionPanel />
      <div className="multi-field-psf-summary">
        {spanUm > 0 && <strong className="multi-field-psf-scale"
          title={uiText("All fields use the widest computed square. Areas outside each calculated image are black.")}>
          {scaleText}
        </strong>}
        <span><strong>{rows}×{columns}</strong> {uiText("grid")}</span>
        <span>{activePointCount} {uiText("field points")}</span>
        <span>{spectralJobCount} {uiText("spectral PSFs")}</span>
        <span>{uiText(fieldDefinition.mode === 'angle' ? 'Angle field' : fieldDefinition.mode === 'imageheight' ? 'Image-height field' : 'Object-height field')}</span>
        <span title={uiText("Every local field PSF is transformed into these global image coordinates")}>{uiText("Global image: +Y ↑ · +X →")}</span>
        {beyondImage > 0 && <span role="status" className="multi-field-psf-outside">
          {uiText("Diagnostic points beyond the circular image aperture")} ({imageRadius} mm) · {beyondImage}/{activePointCount}
        </span>}
        {tiles.length ? <span>{completedCount} {uiText("complete")}{failedCount ? ` · ${failedCount} unavailable` : ''}</span> : null}
      </div>
      {(busy || !!progressText) ? <ProgressBar value={progress} text={progressText || 'Working...'} /> : null}
      {error ? <div className="analysis-window-error">{uiText(error)}</div> : null}
      <div className="multi-field-psf-scroll is-mosaic">
        {tiles.length ? (
          <PsfMosaicCanvas
            tiles={tiles}
            spanUm={spanUm}
            unit={fieldDefinition.unit}
            onSelect={setSelectedKey}
          />
        ) : (
          <div className="multi-field-psf-empty"><strong>{uiText("Multi-Field PSF")}</strong><span>{uiText("Choose a Field Grid and press Show. Every PSF is placed at its global field position.")}</span></div>
        )}
      </div>
      {selectedTile?.image ? (
        <div className="multi-field-psf-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedKey(null); }}>
          <section className="multi-field-psf-dialog" role="dialog" aria-modal="true" aria-label={uiText("Field PSF detail")}>
            <header><div><strong>{uiText("Field PSF")}</strong><span>X {selectedTile.x.toFixed(4)}, Y {selectedTile.y.toFixed(4)} {uiText(fieldDefinition.unit)}</span><span>{scaleText}</span></div><button type="button" onClick={() => setSelectedKey(null)} aria-label={uiText("Close PSF detail")}>{uiText("Close")}</button></header>
            <PsfCanvas image={selectedTile.image} spanUm={spanUm} />
            <div className="multi-field-psf-dialog__metrics">
              <span><small>{uiText("Strehl")}</small>{formatMetric(selectedTile.metrics?.strehlRatio, 4)}</span>
              <span><small>OPD RMS</small>{formatMetric(selectedTile.metrics?.opdRmsUm, 4)} µm</span>
              <span><small>FWHM X</small>{formatMetric(selectedTile.metrics?.fwhm?.x, 3)} µm</span>
              <span><small>FWHM Y</small>{formatMetric(selectedTile.metrics?.fwhm?.y, 3)} µm</span>
              <span><small>{uiText("Field azimuth")}</small>{formatMetric(selectedTile.fieldAzimuthDeg, 2)}°</span>
              <span><small>{uiText("Backend")}</small>{selectedTile.backend || '—'}</span>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}
