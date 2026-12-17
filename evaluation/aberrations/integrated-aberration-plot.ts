import { wavelengthColor as getColorForWavelength } from '../../src/shared/spectral-color.ts';
import { aberrationSheet } from './aberration-sheet';
import { installAppearance } from '../../src/shared/appearance.ts';


function inferObjectFieldMode(objects) {
    const rows = Array.isArray(objects) ? objects : [];
    const pickTag = (o) => {
        const raw = o?.position ?? o?.fieldType ?? o?.field_type ?? o?.field ?? o?.type;
        return (raw ?? '').toString().toLowerCase();
    };
    const tags = rows.map(pickTag).filter(Boolean);

    const hasRect = tags.some(t => t.includes('rect') || t.includes('rectangle'));
    const hasHeight = tags.some(t => t.includes('height'));
    if (hasRect || hasHeight) return { mode: 'height' };

    const hasAngle = tags.some(t => t.includes('angle'));
    if (hasAngle) return { mode: 'angle' };

    // Fallback (データ列から推定)
    const hasNumericHeight = rows.some(o => {
        const h = parseFloat(o?.yHeight ?? o?.y ?? o?.height ?? o?.y_height ?? NaN);
        return Number.isFinite(h) && Math.abs(h) > 0;
    });
    return { mode: hasNumericHeight ? 'height' : 'angle' };
}

function resolveFieldAxisLabel(objects) {
    const rows = Array.isArray(objects) ? objects : [];
    const tags = rows
        .map((o) => String(o?.__cooptOriginalPosition ?? o?.position ?? o?.fieldType ?? o?.field_type ?? o?.field ?? o?.type ?? '').toLowerCase())
        .filter(Boolean);

    if (tags.some((tag) => tag.includes('imageheight'))) {
        return {
            mode: 'height',
            axisTitle: 'Image Height (mm)',
            infoLabel: 'image heights'
        };
    }

    if (tags.some((tag) => tag.includes('rect') || tag.includes('rectangle') || tag.includes('height'))) {
        return {
            mode: 'height',
            axisTitle: 'Object Height (mm)',
            infoLabel: 'object heights'
        };
    }

    return {
        mode: 'angle',
        axisTitle: 'Object Angle θ (deg)',
        infoLabel: 'object angles'
    };
}

/**
 * 統合収差図を表示
 * @param {Object} longitudinalData - 球面収差データ
 * @param {Object} astigmatismData - 非点収差データ
 * @param {Object} distortionData - 歪曲収差データ
 * @param {Object} options - 表示オプション
 */
export function plotIntegratedAberrationDiagram(longitudinalData, astigmatismData, distortionData, lcaData, options: {
    containerElement?: HTMLElement;
    infoElement?: HTMLElement;
    transverse?: unknown;
    missingDistortionScale?: boolean;
    width?: number;
    height?: number;
    mainTitle?: string;
    configName?: string;
    objectRows?: unknown[];
} = {}) {
    console.log('📊 統合収差図作成開始');

    const containerElement = options?.containerElement || null;
    const infoElement = options?.infoElement || null;

    // popup/container描画モード
    if (containerElement) {
        const doc = containerElement.ownerDocument;
        const targetWindow = doc?.defaultView || window;
        const chartApi = targetWindow?.OpticsChart || (typeof OpticsChart !== 'undefined' ? OpticsChart : null);
        if (!chartApi) {
            console.error('❌ OpticsChart library is not loaded');
            alert('OpticsChart がロードされていません。');
            return;
        }

        const defaultOptions = {
            width: 1440,
            height: 600,
            mainTitle: 'Integrated Aberration Diagram',
            configName: '',
            ...options
        };
        const plotOptions = { ...defaultOptions, ...options };

        createIntegratedPlot({
            targetWindow,
            chartApi,
            containerElement,
            infoElement
        }, longitudinalData, astigmatismData, distortionData, lcaData, plotOptions);
        return;
    }

    // legacy: 新しいウィンドウを作成して描画
    if (typeof OpticsChart === 'undefined') {
        console.error('❌ OpticsChart library is not loaded');
        alert('OpticsChart がロードされていません。HTMLファイルにOpticsChartを含めてください。');
        return;
    }

    const newWindow = window.open('', '_blank', 'width=1600,height=1024');
    if (!newWindow) {
        alert('ポップアップブロックが有効になっている可能性があります。');
        return;
    }

    const defaultOptions = {
        width: 1440,
        height: 600,
        mainTitle: 'Integrated Aberration Diagram',
        configName: '',
        ...options
    };

    const plotOptions = { ...defaultOptions, ...options };

    newWindow.document.write(`
        <!DOCTYPE html>
        <html>
        <head>
            <meta charset="UTF-8">
            <title>Integrated Aberration Diagram</title>
            <script>window.OpticsChart = (window.opener || window.parent).OpticsChart.inDocument(document);</script>
            <style>
                body {
                    font-family: Arial, sans-serif;
                    margin: 20px;
                    background-color: #f5f5f5;
                }
                h1 {
                    text-align: center;
                    color: #333;
                    margin-bottom: 20px;
                }
                #plot-container {
                    background-color: white;
                    padding: 20px;
                    border-radius: 8px;
                    box-shadow: 0 2px 4px rgba(0,0,0,0.1);
                }
                .info-panel {
                    margin-top: 20px;
                    padding: 15px;
                    background-color: #f9f9f9;
                    border-left: 4px solid #4CAF50;
                    border-radius: 4px;
                }
                .info-panel h3 {
                    margin-top: 0;
                    color: #4CAF50;
                }
            </style>
        </head>
        <body>
            <h1>${plotOptions.mainTitle}</h1>
            <div id="plot-container"></div>
            <div class="info-panel" id="info-panel"></div>
        </body>
        </html>
    `);
    newWindow.document.close();
    installAppearance(newWindow);

    createIntegratedPlot({targetWindow: newWindow, chartApi: newWindow.OpticsChart,
        containerElement: newWindow.document.getElementById('plot-container'),
        infoElement: newWindow.document.getElementById('info-panel')
    }, longitudinalData, astigmatismData, distortionData, lcaData, plotOptions);
}

/**
 * 統合プロットを作成
 */
function createIntegratedPlot(target, longitudinalData, astigmatismData, distortionData, lcaData, options) {
    const targetWindow = target?.targetWindow || window;
    const chartApi = target?.chartApi || targetWindow?.OpticsChart;
    const containerElement = target?.containerElement || targetWindow?.document?.getElementById?.('plot-container');
    const infoElement = target?.infoElement || null;

    if (!chartApi) {
        console.error('❌ OpticsChart library is not loaded (createIntegratedPlot)');
        return;
    }
    if (!containerElement) {
        console.error('❌ Plot container is missing (createIntegratedPlot)');
        return;
    }

    const traces = [];
    // Object table (Angle / Rectangle) からモード判定
    let objectRows = Array.isArray(options?.objectRows) ? options.objectRows : [];
    if (!objectRows.length) {
        try {
            const openerWindow = targetWindow.opener || window;
            objectRows = openerWindow?.tableObject?.getData?.() || [];
        } catch (_) {
            objectRows = [];
        }
    }
    const fieldMode = inferObjectFieldMode(objectRows);
    const heightMode = fieldMode.mode === 'height';
    const fieldAxisLabel = resolveFieldAxisLabel(objectRows);
    const astigFieldMode = (() => {
        const mode = String(astigmatismData?.fieldMode || '').toLowerCase();
        if (mode === 'angle' || mode === 'height') return mode;
        const fsList = Array.isArray(astigmatismData?.fieldSettings) ? astigmatismData.fieldSettings : [];
        const hasHeight = fsList.some((fs) => {
            const pos = String(fs?.position || fs?.fieldType || '').toLowerCase();
            return pos.includes('rect') || pos.includes('height');
        });
        return hasHeight ? 'height' : 'angle';
    })();
    const getAstigFieldValue = (point) => {
        if (!point || typeof point !== 'object') return null;
        const raw = (astigFieldMode === 'height')
            ? (point.fieldValue ?? point.objectHeight ?? point.yHeight ?? point.fieldAngle)
            : (point.fieldAngle ?? point.fieldValue ?? point.objectAngle ?? point.yHeightAngle);
        const n = Number(raw);
        return Number.isFinite(n) ? n : null;
    };
    
    // ===========================================
    // 1. 球面収差（左側：subplot 1）
    // ===========================================
    if (longitudinalData && longitudinalData.meridionalData) {
        // メリディオナル光線（実線）
        longitudinalData.meridionalData.forEach((data, index) => {
            const wavelength = data.wavelength;
            const wavelengthNm = (wavelength * 1000).toFixed(1);
            const color = getColorForWavelength(wavelength);
            
            const sortedPoints = [...data.points].sort((a, b) => a.pupilCoordinate - b.pupilCoordinate);
            const xValues = sortedPoints.map(p => p.longitudinalAberration);
            const yValues = sortedPoints.map(p => p.pupilCoordinate);
            
            traces.push({
                x: xValues,
                y: yValues,
                mode: 'lines',
                type: 'scatter',
                wavelengthNm: Number(wavelengthNm), name: `SA ${wavelengthNm}nm`,
                line: { color: color, width: 2 },
                xaxis: 'x',
                yaxis: 'y',
                legendgroup: `spherical-${wavelengthNm}`,
                showlegend: true
            });
        });
        
        // サジタル光線（破線）
        if (longitudinalData.sagittalData) {
            longitudinalData.sagittalData.forEach((data, index) => {
                const wavelength = data.wavelength;
                const wavelengthNm = (wavelength * 1000).toFixed(1);
                const color = getColorForWavelength(wavelength);
                
                const sortedPoints = [...data.points].sort((a, b) => a.pupilCoordinate - b.pupilCoordinate);
                const xValues = sortedPoints.map(p => p.longitudinalAberration);
                const yValues = sortedPoints.map(p => p.pupilCoordinate);
                
                traces.push({
                    x: xValues,
                    y: yValues,
                    mode: 'lines',
                    type: 'scatter',
                    wavelengthNm: Number(wavelengthNm), name: `${wavelengthNm}nm (S)`,
                    line: { color: color, width: 2, dash: 'dash' },
                    xaxis: 'x',
                    yaxis: 'y',
                    legendgroup: `spherical-${wavelengthNm}`,
                    showlegend: false
                });
            });
        }
    }
    
    // ===========================================
    // 2. 非点収差（中央：subplot 2）
    // ===========================================
    if (astigmatismData && astigmatismData.data && astigmatismData.data.length > 0) {
        // 波長ごとにデータをグループ化
        const wavelengthGroups: Record<string, Array<{
            meridionalDeviation?: number;
            sagittalDeviation?: number;
            fieldValue?: number;
            fieldAngle?: number;
        }>> = {};
        astigmatismData.data.forEach(point => {
            const wl = point.wavelength;
            if (!wavelengthGroups[wl]) {
                wavelengthGroups[wl] = [];
            }
            wavelengthGroups[wl].push(point);
        });
        
        // 各波長のメリディオナル・サジタル曲線を描画
        Object.entries(wavelengthGroups).forEach(([wavelength, points]) => {
            const wl = parseFloat(wavelength);
            const wavelengthNm = (wl * 1000).toFixed(1);
            const color = getColorForWavelength(wl);
            
            // フィールド値（角度/高さ）でソート
            const sortedPoints = points
                .map((p) => ({ p, v: getAstigFieldValue(p) }))
                .filter((entry) => Number.isFinite(entry.v))
                .sort((a, b) => Number(a.v) - Number(b.v));
            
            // メリディオナル曲線（実線）
            const meridionalX = sortedPoints.map(({ p }) =>
                Number.isFinite(p?.meridionalDeviation) ? p.meridionalDeviation : null);
            const meridionalY = sortedPoints.map(({ v }) => Number(v));
            if (meridionalX.some(Number.isFinite)) {
                traces.push({
                    x: meridionalX,
                    y: meridionalY,
                    mode: 'lines',
                    type: 'scatter',
                    branch: 'M', wavelengthNm: Number(wavelengthNm), name: `AS ${wavelengthNm}nm (M)`,
                    line: { color: color, width: 2 },
                    xaxis: 'x2',
                    yaxis: 'y2',
                    legendgroup: `astigmatism-${wavelengthNm}`,
                    showlegend: true
                });
            }
            
            // サジタル曲線（実線）
            const sagittalX = sortedPoints.map(({ p }) =>
                Number.isFinite(p?.sagittalDeviation) ? p.sagittalDeviation : null);
            const sagittalY = sortedPoints.map(({ v }) => Number(v));
            if (sagittalX.some(Number.isFinite)) {
                traces.push({
                    x: sagittalX,
                    y: sagittalY,
                    mode: 'lines',
                    type: 'scatter',
                    wavelengthNm: Number(wavelengthNm), name: `${wavelengthNm}nm (S)`,
                    line: { color: color, width: 2, dash: 'dash' },
                    xaxis: 'x2',
                    yaxis: 'y2',
                    legendgroup: `astigmatism-${wavelengthNm}`,
                    showlegend: false
                });
            }
        });
    }
    
    // ===========================================
    // 3. 歪曲収差（右側：subplot 3）
    // ===========================================
    if (distortionData && Array.isArray(distortionData)) {
        // 各波長の歪曲収差をプロット
        distortionData.forEach((wavelengthData, index) => {
            const { wavelength, data } = wavelengthData;
            
            if (data && data.fieldValues && data.distortionPercent) {
                const pairCount = Math.min(data.fieldValues.length, data.distortionPercent.length);
                const xValues = [];
                const yValues = [];
                for (let i = 0; i < pairCount; i += 1) {
                    const x = data.distortionPercent[i];
                    const y = Number(data.fieldValues[i]);
                    if (!(typeof x === 'number' && Number.isFinite(x))) continue;
                    if (!Number.isFinite(y)) continue;
                    xValues.push(x);
                    yValues.push(y);
                }
                
                if (xValues.length > 0) {
                    const wavelengthNm = (wavelength * 1000).toFixed(1);
                    const color = getColorForWavelength(wavelength);
                    
                    traces.push({
                        x: xValues,
                        y: yValues,
                        mode: 'lines',
                        type: 'scatter',
                        connectgaps: true,
                        wavelengthNm: Number(wavelengthNm), name: `DIST ${wavelengthNm}nm`,
                        line: { color: color, width: 2 },
                        xaxis: 'x3',
                        yaxis: 'y3',
                        legendgroup: `distortion-${wavelengthNm}`,
                        showlegend: true
                    });
                }
            }
        });
    }

    // ===========================================
    // 4. Lateral Chromatic Aberration（右端：subplot 4）
    // ===========================================
    if (lcaData && Array.isArray(lcaData.dataByWavelength)) {
        const fieldValues = Array.isArray(lcaData.fieldValues) ? lcaData.fieldValues : [];
        const referenceWavelength = Number.isFinite(Number(lcaData.referenceWavelength))
            ? Number(lcaData.referenceWavelength)
            : 0.5876;

        lcaData.dataByWavelength.forEach((entry) => {
            const wavelength = Number(entry?.wavelength);
            if (!Number.isFinite(wavelength)) return;
            if (Math.abs(wavelength - referenceWavelength) < 1e-6) return;
            const displacements = Array.isArray(entry?.displacements) ? entry.displacements : [];
            if (displacements.length === 0) return;

            const wavelengthNm = (wavelength * 1000).toFixed(1);
            const color = getColorForWavelength(wavelength);
            traces.push({
                x: displacements,
                y: fieldValues,
                mode: 'lines',
                type: 'scatter',
                wavelengthNm: Number(wavelengthNm), name: `LCA ${wavelengthNm}nm`,
                line: { color: color, width: 2 },
                xaxis: 'x4',
                yaxis: 'y4',
                legendgroup: `lca-${wavelengthNm}`,
                showlegend: true
            });
        });
    }
    
    const sheet = aberrationSheet({summary: traces, transverse: options.transverse, objectRows, missingDistortionScale:options.missingDistortionScale,
        fieldAxis: fieldAxisLabel.axisTitle, configName: options.configName});
    chartApi.render(containerElement, sheet.traces, sheet.layout);

    // 情報パネルの更新（任意）
    if (infoElement) {
        updateInfoPanel({ infoElement }, longitudinalData, astigmatismData, distortionData, lcaData, fieldAxisLabel);
    }
    
    console.log('✅ 統合収差図作成完了');
}

/**
 * 情報パネルを更新
 */
function updateInfoPanel(target, longitudinalData, astigmatismData, distortionData, lcaData, fieldAxisLabel = { mode: 'angle', axisTitle: 'Object Angle θ (deg)', infoLabel: 'object angles' }) {
    const infoPanel = target?.infoElement || null;
    if (!infoPanel) return;
    
    let html = '<h3>Aberration Diagram Information</h3>';
    html += '<ul>';
    
    if (longitudinalData) {
        const wavelengths = longitudinalData.meridionalData?.map(d => 
            `${(d.wavelength * 1000).toFixed(1)}nm`
        ).join(', ') || 'N/A';
        html += `<li><strong>Spherical Aberration:</strong> Wavelengths ${wavelengths}</li>`;
    }
    
    if (astigmatismData && astigmatismData.data) {
        const astigFieldMode = (() => {
            const mode = String(astigmatismData?.fieldMode || '').toLowerCase();
            if (mode === 'angle' || mode === 'height') return mode;
            const fsList = Array.isArray(astigmatismData?.fieldSettings) ? astigmatismData.fieldSettings : [];
            const hasHeight = fsList.some((fs: any) => {
                const pos = String(fs?.position || fs?.fieldType || '').toLowerCase();
                return pos.includes('rect') || pos.includes('height');
            });
            return hasHeight ? 'height' : 'angle';
        })();
        const fieldValues = (astigmatismData.data || [])
            .map((p: any) => {
                const raw = (astigFieldMode === 'height')
                    ? (p?.fieldValue ?? p?.objectHeight ?? p?.yHeight ?? p?.fieldAngle)
                    : (p?.fieldAngle ?? p?.fieldValue ?? p?.objectAngle ?? p?.yHeightAngle);
                const n = Number(raw);
                return Number.isFinite(n) ? n : null;
            })
            .filter((v: any) => Number.isFinite(v));
        // ユニークなフィールド値をカウント
        const uniqueFieldValues = new Set(fieldValues);
        const fieldCount = uniqueFieldValues.size;
        const fieldLabel = fieldAxisLabel?.infoLabel || 'object angles';
        html += `<li><strong>Astigmatism:</strong> ${fieldCount} ${fieldLabel}</li>`;
    }
    
    if (distortionData && Array.isArray(distortionData)) {
        // 全波長の歪曲収差から最大値を計算
        let maxDistortion = 0;
        distortionData.forEach(wavelengthData => {
            if (wavelengthData.data && wavelengthData.data.distortionPercent) {
                wavelengthData.data.distortionPercent.forEach(val => {
                    if (val !== null) {
                        maxDistortion = Math.max(maxDistortion, Math.abs(val));
                    }
                });
            }
        });
        html += `<li><strong>Distortion:</strong> Maximum ${maxDistortion.toFixed(2)}%</li>`;
    }

    if (lcaData && Array.isArray(lcaData.dataByWavelength)) {
        const ref = Number.isFinite(Number(lcaData.referenceWavelength)) ? Number(lcaData.referenceWavelength) : 0.5876;
        const wavelengths = lcaData.dataByWavelength
            .map((d: any) => Number(d?.wavelength))
            .filter((w: number) => Number.isFinite(w) && Math.abs(w - ref) >= 1e-6)
            .map((w: number) => `${(w * 1000).toFixed(1)}nm`);
        if (wavelengths.length > 0) {
            html += `<li><strong>LCA:</strong> Wavelengths ${wavelengths.join(', ')}</li>`;
        }
    }
    
    html += '</ul>';
    html += '<p><em>Legend: M=Meridional, S=Sagittal</em></p>';
    
    infoPanel.innerHTML = html;
}
