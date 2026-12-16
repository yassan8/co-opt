import { storageSetItem } from '../utils/local-storage-gateway.ts';
import { seidelShapeMessage } from '../raytracing/core/versioned-trace.ts';
import { uiText } from '../src/shared/ui-language';
import { trackAnalysisRun } from '../src/shared/analysis-result';
import { computationFailed, currentExecution } from '../src/shared/execution';

export type SystemDataAction = 'paraxial' | 'seidel' | 'seidel-afocal' | 'transform';

export function setSystemDataText(text: string): void {
    const w = window as any;
    const value = String(text ?? '');
    try {
        w.__cooptSystemDataText = value;
    } catch (_) {}
    try {
        storageSetItem('coopt.systemDataText', value);
    } catch (_) {}
    try {
        if (typeof w.__cooptPushSystemDataText === 'function') {
            w.__cooptPushSystemDataText(value);
            return;
        }
    } catch (_) {}
    try {
        const textarea = (document.getElementById('system-data')
            || document.getElementById('systemData')
            || document.querySelector('textarea[data-system-data]')
            || document.querySelector('#system-data, #systemData, textarea.system-data')) as HTMLTextAreaElement | null;
        if (textarea) textarea.value = value;
    } catch (_) {}
}

async function calculateAfocal() {
    const w = window as any;
    const { calculateAfocalSeidelCoefficientsIntegrated } = await import('../evaluation/aberrations/seidel-coefficients-afocal.js');
    const { formatSeidelCoefficients } = await import('../evaluation/aberrations/seidel-coefficients.js');

    const opticalSystemRows = w.getOpticalSystemRows ? w.getOpticalSystemRows() : [];
    const objectRows = w.getObjectTableRows ? w.getObjectTableRows() : [];

    if (opticalSystemRows.length === 0) {
        console.error('❌ Optical system data is empty');
        alert('光学系データがありません。');
        return;
    }

    const wavelength = (() => {
        if (typeof w.getPrimaryWavelength === 'function') {
            const wl = Number(w.getPrimaryWavelength());
            if (Number.isFinite(wl) && wl > 0) return wl;
        }
        alert('Primary wavelength is unavailable. Please set Source Primary Wavelength.');
        return NaN;
    })();
    if (!Number.isFinite(wavelength) || wavelength <= 0) return;

    let stopIndex = opticalSystemRows.findIndex((row: any) =>
        row['object type'] === 'Stop' || row.object === 'Stop'
    );

    if (stopIndex === -1) {
        console.warn('⚠️ Stop surface not found, using surface 1');
        stopIndex = 1;
    }

    const refFLInput = document.getElementById('reference-focal-length') as HTMLInputElement | null;
    let referenceFocalLength: number | undefined = undefined;

    if (refFLInput) {
        const raw = refFLInput.value.trim();
        if (raw !== '' && raw.toLowerCase() !== 'auto') {
            const parsed = parseFloat(raw);
            referenceFocalLength = isFinite(parsed) ? parsed : undefined;
        }
    }

    const result = calculateAfocalSeidelCoefficientsIntegrated(
        opticalSystemRows,
        wavelength,
        stopIndex,
        objectRows,
        referenceFocalLength
    );

    if (!result) {
        console.error('❌ Afocal Seidel coefficients calculation failed');
        alert('アフォーカル系収差係数の計算に失敗しました。');
        return;
    }

    setSystemDataText(formatSeidelCoefficients(result));

    if (typeof w.renderBlockContributionSummaryFromSeidel === 'function') {
        try {
            w.renderBlockContributionSummaryFromSeidel(result, opticalSystemRows);
        } catch (e) {
            console.warn('⚠️ Block contribution summary render failed (afocal):', e);
        }
    }
    return true;
}

// Keep the action with the mounted control. A global DOM startup pass can run
// either before or after the first click when a second window is opened.
export function runSystemDataCalculation(kind: SystemDataAction) {
    trackAnalysisRun(async () => {
        const w = window as any;
        const owner = currentExecution();
        try {
            const ok = kind === 'transform' ? await w.displayCoordinateTransformMatrix?.()
                : kind === 'paraxial' ? await w.outputParaxialDataToDebug?.(w.tableOpticalSystem)
                : kind === 'seidel' ? await w.outputSeidelCoefficientsToDebug?.()
                : await calculateAfocal();
            if (ok !== true) {
                computationFailed(undefined, owner);
            } else if (kind !== 'transform') {
                // The transform reports the kernel from the computation itself.
                const stage = kind === 'paraxial' ? 'Paraxial calculation' : 'Seidel coefficients';
                owner?.add({stage, engine: 'javascript'});
            }
        } catch (error) {
            computationFailed(error, owner);
            if (error instanceof Error && error.message === seidelShapeMessage) {
                setSystemDataText(uiText(seidelShapeMessage));
                return;
            }
            console.error('System data calculation failed', kind, error);
            if (kind === 'seidel-afocal') alert(String(error));
        }
    }, 'system-data');
}
