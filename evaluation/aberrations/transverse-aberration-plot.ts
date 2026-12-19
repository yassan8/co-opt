import { installAppearance } from '../../src/shared/appearance.ts';
import { aberrationSheet } from './aberration-sheet';
import { OpticsChart } from '../../src/shared/optics-chart';

export function plotTransverseAberration(containerId, aberrationData, options: any = {}) {
    const container = typeof containerId === 'string' ? document.getElementById(containerId) : containerId;
    if (!container) throw new Error('Transverse aberration container missing');
    const sheet = aberrationSheet({ transverse: aberrationData, objectRows: options.objectRows, limit: options.autoScaleFloorMm });
    const optics = sheet.layout.optics;
    Object.assign(optics, {autoLimit: optics.limit});
    if (Number.isFinite(options.fixedScaleMm) && options.fixedScaleMm > 0) optics.limit = options.fixedScaleMm;
    if (!sheet.traces.length) throw new Error('No transverse fan samples');
    if (typeof containerId === 'string') updateAberrationInfoPanel(aberrationData,containerId);
    // The analysis may be computed in the parent and displayed in an MDI frame.
    // Register it with the API that owns the frame's resize, reset and zoom.
    const chart = container.ownerDocument?.defaultView?.OpticsChart ?? OpticsChart;
    return chart.render(container,sheet.traces,sheet.layout);
}

export function plotTransverseAberrationDiagram(aberrationData, containerId = 'transverse-aberration-container', targetDocument = document) {
    console.log('🔄 従来形式の横収差図表示（OpticsChart版へ変換）');
    
    // 新形式のデータ構造に変換
    const convertedData = convertLegacyDataFormat(aberrationData);
    
    // OpticsChart版で表示
    plotTransverseAberration(targetDocument.getElementById(containerId), convertedData, {
        title: 'Transverse Aberration Diagram',
        width: 1000,
        height: 600
    });
}

/**
 * 従来形式のデータを新形式に変換
 * @param {Object} legacyData - 従来形式のデータ
 * @returns {Object} 新形式のデータ
 */
function convertLegacyDataFormat(legacyData) {
    console.log('🔄 データ変換開始:', legacyData);
    
    const convertedData = {
        fieldSettings: legacyData.fieldSettings || [],
        wavelength: legacyData.wavelength || 0.5876,
        targetSurface: legacyData.targetSurface || 0,
        stopSurface: legacyData.stopSurface || 0,
        stopRadius: legacyData.stopRadius || 5,
        isFiniteSystem: legacyData.isFiniteSystem || false,
        meridionalData: [],
        sagittalData: [],
        metadata: legacyData.metadata || {}
    };
    
    // メリジオナルデータの変換
    if (legacyData.meridionalData) {
        console.log('🔄 メリジオナルデータ変換:', legacyData.meridionalData);
        console.log(`🔄 メリジオナルデータ配列長: ${legacyData.meridionalData.length}`);
        console.log(`🔄 fieldSettings配列長: ${legacyData.fieldSettings.length}`);
        
        legacyData.meridionalData.forEach((data, index) => {
            const fieldSetting = legacyData.fieldSettings[index] || { displayName: `Field ${index + 1}` };
            
            console.log(`🔍 Field ${index}: fieldSetting =`, fieldSetting);
            console.log(`🔍 Field ${index}: data.points length = ${data.points ? data.points.length : 'undefined'}`);
            
            // サンプルポイントをログ出力
            if (data.points && data.points.length > 0) {
                console.log(`🔍 Field ${index} メリジオナル sample points:`, data.points.slice(0, 3));
                // 全てのポイントの収差値をチェック
                const aberrationValues = data.points.map(p => p.transverseAberration);
                console.log(`🔍 Field ${index} メリジオナル収差値範囲: [${Math.min(...aberrationValues).toFixed(6)}, ${Math.max(...aberrationValues).toFixed(6)}]`);
                
                // データが同一かチェック
                if (index > 0) {
                    const prevData = legacyData.meridionalData[index - 1];
                    if (prevData && prevData.points && prevData.points.length > 0) {
                        const currentFirst = data.points[0];
                        const prevFirst = prevData.points[0];
                        const isSame = (
                            currentFirst.pupilCoordinate === prevFirst.pupilCoordinate &&
                            currentFirst.transverseAberration === prevFirst.transverseAberration
                        );
                        console.log(`🔍 Field ${index} vs Field ${index-1} データ同一: ${isSame}`);
                        
                        // 詳細比較
                        if (isSame) {
                            console.log(`❌ Field ${index}: 収差データが前のフィールドと同一です！`);
                            console.log(`   Current field angle: ${fieldSetting.fieldAngle}°`);
                            console.log(`   Previous field angle: ${legacyData.fieldSettings[index-1]?.fieldAngle}°`);
                            console.log(`   Current aberration: ${currentFirst.transverseAberration}`);
                            console.log(`   Previous aberration: ${prevFirst.transverseAberration}`);
                        }
                    }
                }
            }
            
            convertedData.meridionalData.push({
                fieldSetting: fieldSetting,
                rayType: 'meridional',
                points: data.points ? data.points.map(p => ({
                    pupilCoordinate: p.pupilCoordinate || p.normalizedPupilCoord || p.pupilCoord || 0,
                    transverseAberration: p.transverseAberration || 0,
                    actualCoordinate: {
                        x: p.imageX || 0,
                        y: p.imageY || 0
                    },
                    chiefReference: {
                        x: 0,
                        y: 0
                    }
                })) : [],
                // オフセット情報を保持
                hasOffset: data.hasOffset || false,
                zeroAberrationPosition: data.zeroAberrationPosition || null,
                offsetMethod: data.offsetMethod || 'none'
            });
        });
    }
    
    // サジタルデータの変換
    if (legacyData.sagittalData) {
        console.log('🔄 サジタルデータ変換:', legacyData.sagittalData);
        console.log(`🔄 サジタルデータ配列長: ${legacyData.sagittalData.length}`);
        
        legacyData.sagittalData.forEach((data, index) => {
            const fieldSetting = legacyData.fieldSettings[index] || { displayName: `Field ${index + 1}` };
            
            console.log(`🔍 Field ${index}: サジタル fieldSetting =`, fieldSetting);
            console.log(`🔍 Field ${index}: サジタル data.points length = ${data.points ? data.points.length : 'undefined'}`);
            
            // サンプルポイントをログ出力
            if (data.points && data.points.length > 0) {
                console.log(`🔍 Field ${index} サジタル sample points:`, data.points.slice(0, 3));
                // 全てのポイントの収差値をチェック
                const aberrationValues = data.points.map(p => p.transverseAberration);
                console.log(`🔍 Field ${index} サジタル収差値範囲: [${Math.min(...aberrationValues).toFixed(6)}, ${Math.max(...aberrationValues).toFixed(6)}]`);
                
                // データが同一かチェック
                if (index > 0) {
                    const prevData = legacyData.sagittalData[index - 1];
                    if (prevData && prevData.points && prevData.points.length > 0) {
                        const currentFirst = data.points[0];
                        const prevFirst = prevData.points[0];
                        const isSame = (
                            currentFirst.pupilCoordinate === prevFirst.pupilCoordinate &&
                            currentFirst.transverseAberration === prevFirst.transverseAberration
                        );
                        console.log(`🔍 Field ${index} vs Field ${index-1} サジタルデータ同一: ${isSame}`);
                        
                        // 詳細比較
                        if (isSame) {
                            console.log(`❌ Field ${index}: サジタル収差データが前のフィールドと同一です！`);
                            console.log(`   Current field angle: ${fieldSetting.fieldAngle}°`);
                            console.log(`   Previous field angle: ${legacyData.fieldSettings[index-1]?.fieldAngle}°`);
                            console.log(`   Current aberration: ${currentFirst.transverseAberration}`);
                            console.log(`   Previous aberration: ${prevFirst.transverseAberration}`);
                        }
                    }
                }
            }
            
            convertedData.sagittalData.push({
                fieldSetting: fieldSetting,
                rayType: 'sagittal',
                points: data.points ? data.points.map(p => ({
                    pupilCoordinate: p.pupilCoordinate || p.normalizedPupilCoord || p.pupilCoord || 0,
                    transverseAberration: p.transverseAberration || 0,
                    actualCoordinate: {
                        x: p.imageX || 0,
                        y: p.imageY || 0
                    },
                    chiefReference: {
                        x: 0,
                        y: 0
                    }
                })) : [],
                // オフセット情報を保持
                hasOffset: data.hasOffset || false,
                zeroAberrationPosition: data.zeroAberrationPosition || null,
                offsetMethod: data.offsetMethod || 'none'
            });
        });
    }
    
    console.log('✅ データ変換完了:', convertedData);
    return convertedData;
}

/**
 * 新しいウィンドウで横収差図を表示する
 * @param {Object} aberrationData - 横収差データ
 */
export function showTransverseAberrationInNewWindow(aberrationData) {
    console.log('🚀 新しいウィンドウで横収差図を表示します');

    // 1. 新しいウィンドウを開く
    const newWindow = window.open('', '_blank', 'width=1200,height=800,resizable=yes,scrollbars=yes');
    if (!newWindow) {
        console.error('❌ ポップアップウィンドウを開けませんでした。ポップアップブロッカーを確認してください。');
        alert('ポップアップウィンドウを開けませんでした。ブラウザのポップアップブロッカーを無効にしてください。');
        return;
    }

    newWindow.document.title = 'Transverse Aberration Plot';
    installAppearance(newWindow);
    newWindow.document.body.style.backgroundColor = 'var(--ui-bg, #f0f0f0)';
    newWindow.document.body.style.margin = '0';
    newWindow.document.body.style.padding = '0';

    const container = newWindow.document.createElement('div');
    container.style.cssText = 'height:100vh;overflow:auto';
    newWindow.document.body.append(container);
    return plotTransverseAberration(container,aberrationData);
}

/**
 * 情報パネルを更新
 * @param {Object} aberrationData - 横収差データ
 * @param {string} containerId - コンテナID
 */
function updateAberrationInfoPanel(aberrationData, containerId) {
    // 情報パネルの要素を探す
    let infoPanel = document.getElementById(containerId + '-info');
    
    if (!infoPanel) {
        // 情報パネルが存在しない場合は作成
        const container = document.getElementById(containerId);
        if (container && container.parentNode) {
            infoPanel = document.createElement('div');
            infoPanel.id = containerId + '-info';
            infoPanel.style.cssText = `
                margin-top: 15px;
                padding: 15px;
                background-color: #f8f9fa;
                border: 1px solid #dee2e6;
                border-radius: 5px;
                font-family: Arial, sans-serif;
                font-size: 14px;
            `;
            container.parentNode.insertBefore(infoPanel, container.nextSibling);
        } else {
            return; // パネル作成に失敗
        }
    }
    
    // 統計情報を計算
    const stats = calculateAberrationStatistics(aberrationData);
    
    // HTML内容を作成
    const infoHTML = `
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 15px;">
            <div>
                <h4 style="margin: 0 0 10px 0; color: #495057;">Calculation Settings</h4>
                <div style="font-size: 13px; line-height: 1.5;">
                    <div><strong>System Type:</strong> ${aberrationData.isFiniteSystem ? 'Finite' : 'Infinite'}</div>
                    <div><strong>Wavelength:</strong> ${aberrationData.wavelength} μm</div>
                    <div><strong>Evaluation Surface:</strong> ${aberrationData.targetSurface + 1}</div>
                    <div><strong>Stop Surface:</strong> ${aberrationData.stopSurface + 1}</div>
                    <div><strong>Object Count:</strong> ${aberrationData.fieldSettings.length}</div>
                </div>
            </div>
            
            <div>
                <h4 style="margin: 0 0 10px 0; color: #495057;">Meridional Statistics</h4>
                <div style="font-size: 13px; line-height: 1.5;">
                    <div><strong>Max Aberration:</strong> ${(stats.meridional.maxAberration * 1000).toFixed(3)} μm</div>
                    <div><strong>RMS Aberration:</strong> ${(stats.meridional.rmsAberration * 1000).toFixed(3)} μm</div>
                    <div><strong>Data Points:</strong> ${stats.meridional.totalPoints}</div>
                </div>
            </div>
            
            <div>
                <h4 style="margin: 0 0 10px 0; color: #495057;">Sagittal Statistics</h4>
                <div style="font-size: 13px; line-height: 1.5;">
                    <div><strong>Max Aberration:</strong> ${(stats.sagittal.maxAberration * 1000).toFixed(3)} μm</div>
                    <div><strong>RMS Aberration:</strong> ${(stats.sagittal.rmsAberration * 1000).toFixed(3)} μm</div>
                    <div><strong>Data Points:</strong> ${stats.sagittal.totalPoints}</div>
                </div>
            </div>
        </div>
        
        <div style="margin-top: 15px; padding-top: 15px; border-top: 1px solid #dee2e6;">
            <h4 style="margin: 0 0 10px 0; color: #495057;">Field Details</h4>
            <div style="font-size: 12px; max-height: 120px; overflow-y: auto;">
                ${aberrationData.fieldSettings.map((field, index) => {
                    const mData = aberrationData.meridionalData[index];
                    const sData = aberrationData.sagittalData[index];
                    const mMax = mData && mData.points.length > 0 ? 
                        (Math.max(...mData.points.map(p => Math.abs(p.transverseAberration))) * 1000).toFixed(3) : 'N/A';
                    const sMax = sData && sData.points.length > 0 ? 
                        (Math.max(...sData.points.map(p => Math.abs(p.transverseAberration))) * 1000).toFixed(3) : 'N/A';
                    
                    return `
                        <div style="margin-bottom: 5px;">
                            <strong>${field.displayName}:</strong> 
                            M=${mMax}μm (${mData ? mData.points.length : 0} pts), 
                            S=${sMax}μm (${sData ? sData.points.length : 0} pts)
                        </div>
                    `;
                }).join('')}
            </div>
        </div>
    `;
    
    infoPanel.innerHTML = infoHTML;
}

/**
 * 横収差統計を計算
 * @param {Object} aberrationData - 横収差データ
 * @returns {Object} 統計情報
 */
function calculateAberrationStatistics(aberrationData) {
    const stats = {
        meridional: {
            maxAberration: 0,
            rmsAberration: 0,
            totalPoints: 0
        },
        sagittal: {
            maxAberration: 0,
            rmsAberration: 0,
            totalPoints: 0
        }
    };
    
    // メリジオナル統計
    let mValues = [];
    aberrationData.meridionalData.forEach(data => {
        if (data.points) {
            data.points.forEach(point => {
                if (!isNaN(point.transverseAberration)) {
                    mValues.push(point.transverseAberration);
                }
            });
        }
    });
    
    if (mValues.length > 0) {
        stats.meridional.maxAberration = Math.max(...mValues.map(Math.abs));
        stats.meridional.rmsAberration = Math.sqrt(mValues.reduce((sum, val) => sum + val * val, 0) / mValues.length);
        stats.meridional.totalPoints = mValues.length;
    }
    
    // サジタル統計
    let sValues = [];
    aberrationData.sagittalData.forEach(data => {
        if (data.points) {
            data.points.forEach(point => {
                if (!isNaN(point.transverseAberration)) {
                    sValues.push(point.transverseAberration);
                }
            });
        }
    });
    
    if (sValues.length > 0) {
        stats.sagittal.maxAberration = Math.max(...sValues.map(Math.abs));
        stats.sagittal.rmsAberration = Math.sqrt(sValues.reduce((sum, val) => sum + val * val, 0) / sValues.length);
        stats.sagittal.totalPoints = sValues.length;
    }
    
    return stats;
}

/**
 * 横収差図の表示オプションを作成
 * @param {Object} customOptions - カスタムオプション
 * @returns {Object} 表示オプション
 */
export function createTransverseAberrationPlotOptions(customOptions = {}) {
    const defaultOptions = {
        width: 1000,
        height: 600,
        title: '横収差図',
        showLegend: true,
        gridLines: true,
        colors: [
            '#1f77b4', '#ff7f0e', '#2ca02c', '#d62728', '#9467bd',
            '#8c564b', '#e377c2', '#7f7f7f', '#bcbd22', '#17becf'
        ]
    };
    
    return { ...defaultOptions, ...customOptions };
}

/**
 * 横収差データをCSV形式でエクスポート
 * @param {Object} aberrationData - 横収差データ
 * @param {string} filename - ファイル名（デフォルト: 'transverse_aberration.csv'）
 */
export function exportTransverseAberrationToCSV(aberrationData, filename = 'transverse_aberration.csv') {
    try {
        let csvContent = 'Field,RayType,PupilCoordinate,TransverseAberration_microns,ActualX,ActualY,ChiefX,ChiefY\n';
        
        // メリジオナルデータ
        aberrationData.meridionalData.forEach(data => {
            data.points.forEach(point => {
                csvContent += `"${data.fieldSetting.displayName}",Meridional,${point.pupilCoordinate},${(point.transverseAberration * 1000).toFixed(3)},${point.actualCoordinate.x},${point.actualCoordinate.y},${point.chiefReference.x},${point.chiefReference.y}\n`;
            });
        });
        
        // サジタルデータ
        aberrationData.sagittalData.forEach(data => {
            data.points.forEach(point => {
                csvContent += `"${data.fieldSetting.displayName}",Sagittal,${point.pupilCoordinate},${(point.transverseAberration * 1000).toFixed(3)},${point.actualCoordinate.x},${point.actualCoordinate.y},${point.chiefReference.x},${point.chiefReference.y}\n`;
            });
        });
        
        // ダウンロード
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        const url = URL.createObjectURL(blob);
        link.setAttribute('href', url);
        link.setAttribute('download', filename);
        link.style.visibility = 'hidden';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        
        console.log(`✅ 横収差データをCSVエクスポート: ${filename}`);
        
    } catch (error) {
        console.error('❌ CSVエクスポートエラー:', error);
    }
}
