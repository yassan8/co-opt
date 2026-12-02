import { uiText } from '../../shared/ui-language';
import { useEffect, useRef, useState } from 'react';
import { 
  handleNewFile, 
  handleSave, 
  handleLoad, 
  handleLoadExample,
  handleClearStorage,
  handleShareUrl,
  handleImportZemax,
  handleExportZemax,
  handleOptimize,
  handleRender3D,
  handleSystemData,
  handleAnalysisSelect,
  handleOpenSettings
} from '../../../ui/toolbar-handlers';
import { getLoadedFileName, getLoadedFileWarn } from '../../../ui/loaded-file-storage';
import { getToolbarCollapsed, setToolbarCollapsed } from '../../../ui/toolbar-collapsed-storage';
import { listBundledExampleProjectFiles } from '../../../utils/default-project-loader.ts';

const EXAMPLE_PROJECT_FILES = listBundledExampleProjectFiles();

export default function MainToolbar({ minimal = false }: { minimal?: boolean }) {
  const resolveToolbarCollapsed = () => {
    return getToolbarCollapsed();
  };

  const resolveLoadedFileName = () => {
    try {
      const name = getLoadedFileName();
      const warn = getLoadedFileWarn();
      if (name) {
        const suffix = warn ? ' (surfaces only)' : '';
        return {
          text: `${name}${suffix}`,
          color: warn ? '#b45309' : '#1a4d8f'
        };
      }
    } catch (_) {}
    return { text: 'No file loaded', color: '#999' };
  };

  const resolveShareLengthState = () => {
    try {
      const rawLength = Number((window as any).__cooptLastShareUrlLength ?? 0);
      if (Number.isFinite(rawLength) && rawLength > 0) {
        return {
          text: `Share URL: ${rawLength} chars`,
          color: '#0f766e'
        };
      }
    } catch (_) {}
    return null;
  };

  const [{ text: loadedFileText, color: loadedFileColor }, setLoadedFile] = useState(resolveLoadedFileName);
  const [isToolbarCollapsed, setIsToolbarCollapsed] = useState(resolveToolbarCollapsed);
  const shareLengthResetTimerRef = useRef<number>(0);

  useEffect(() => {
    const refresh = () => {
      setLoadedFile(resolveLoadedFileName());
    };

    const refreshShareLength = (event?: Event) => {
      const customEvent = event as CustomEvent<{ urlLength?: number }> | undefined;
      const urlLength = Number(customEvent?.detail?.urlLength ?? (window as any).__cooptLastShareUrlLength ?? 0);
      if (!Number.isFinite(urlLength) || urlLength <= 0) return;

      try {
        (window as any).__cooptLastShareUrlLength = urlLength;
      } catch (_) {}

      setLoadedFile({
        text: `Share URL: ${urlLength} chars`,
        color: '#0f766e'
      });

      if (shareLengthResetTimerRef.current > 0) {
        window.clearTimeout(shareLengthResetTimerRef.current);
      }

      shareLengthResetTimerRef.current = window.setTimeout(() => {
        try {
          (window as any).__cooptLastShareUrlLength = 0;
        } catch (_) {}
        setLoadedFile(resolveLoadedFileName());
        shareLengthResetTimerRef.current = 0;
      }, 8000);
    };

    refresh();
    const initialShareLengthState = resolveShareLengthState();
    if (initialShareLengthState) {
      setLoadedFile(initialShareLengthState);
    }

    window.addEventListener('coopt:loaded-file-updated', refresh as EventListener);
    window.addEventListener('coopt:share-url-generated', refreshShareLength as EventListener);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener('coopt:loaded-file-updated', refresh as EventListener);
      window.removeEventListener('coopt:share-url-generated', refreshShareLength as EventListener);
      window.removeEventListener('storage', refresh);
      if (shareLengthResetTimerRef.current > 0) {
        window.clearTimeout(shareLengthResetTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    setToolbarCollapsed(isToolbarCollapsed);
  }, [isToolbarCollapsed]);

  const handleUndoClick = () => {
    if (window.undoHistory) {
      window.undoHistory.undo();
    }
  };

  const handleRedoClick = () => {
    if (window.undoHistory) {
      window.undoHistory.redo();
    }
  };

  const handleToggleToolbar = () => {
    setIsToolbarCollapsed((prev) => !prev);
  };
  
  return (
    <div className="top-buttons-container">
      <div className="top-file-row" id="loaded-file-display">
        <span className="top-file-icon">�</span>
        <span id="loaded-file-name" className="top-file-name" style={{ color: loadedFileColor }}>
          {loadedFileText}
        </span>
        <button id="open-settings-btn" className="top-settings-btn" title={uiText("Settings")} onClick={handleOpenSettings} data-react-handled="1" type="button">
          ⚙️
        </button>
        {!minimal && (
          <button
            id="toggle-toolbar-btn"
            className={`top-toggle-btn${isToolbarCollapsed ? ' collapsed' : ''}`}
            title={uiText("Toggle toolbar")}
            onClick={handleToggleToolbar}
            data-toggle-handled="react"
            type="button"
          >
            ▼
          </button>
        )}
      </div>
      {!minimal && (
      <div
        className={`top-buttons-row${isToolbarCollapsed ? ' collapsed' : ''}`}
        id="top-buttons-row"
      >
        <div className="button-group">
          <span className="button-group-label">{uiText("File")}</span>
          <button id="new-file-btn" onClick={handleNewFile} data-react-handled="1">{uiText("New File")}</button>
          <button id="save-all-btn" onClick={handleSave} data-react-handled="1">{uiText("Save File")}</button>
          <button id="load-all-btn" onClick={handleLoad} data-react-handled="1">{uiText("Load File")}</button>
          <select
            id="load-example-select"
            onChange={(event) => {
              const value = event.currentTarget.value;
              if (value) void handleLoadExample(value);
              event.currentTarget.value = '';
            }}
            data-react-handled="1"
            defaultValue=""
          >
            <option value="">{uiText("Examples")}</option>
            {EXAMPLE_PROJECT_FILES.map((fileName) => (
              <option key={fileName} value={fileName}>{fileName}</option>
            ))}
          </select>
          <button id="share-url-btn" onClick={handleShareUrl} data-react-handled="1">{uiText("Share URL")}</button>
          <button id="clear-storage-btn" onClick={handleClearStorage}>{uiText("Clear Cache")}</button>
        </div>

        <div className="button-group">
          <span className="button-group-label">{uiText("Data")}</span>
          <button
            id="import-zemax-btn"
            title={uiText("Import a Zemax .zmx file (minimal subset)")}
            onClick={handleImportZemax}
            data-react-handled="1"
          >
            {uiText("Import Zemax")}
          </button>
          <button
            id="export-zemax-btn"
            title={uiText("Export current optical system as Zemax .zmx")}
            onClick={handleExportZemax}
            data-react-handled="1"
          >
            {uiText("Export Zemax")}
          </button>
        </div>

        <div className="button-group">
          <span className="button-group-label">{uiText("View")}</span>
          <button id="open-3d-window-btn" title={uiText("Open Render view")} onClick={handleRender3D} data-react-handled="1">
            {uiText("Open Render")}
          </button>
          <button
            id="open-system-data-window-btn"
            title={uiText("Open System Data view")}
            onClick={handleSystemData}
            data-react-handled="1"
            type="button"
          >
            {uiText("Open System Data")}
          </button>
        </div>

        <div className="button-group">
          <span className="button-group-label">{uiText("Tools")}</span>
          <button id="undo-btn" title={uiText("Undo (Ctrl+Z / Cmd+Z)")} onClick={handleUndoClick}>
            {uiText("↶ Undo")}
          </button>
          <button id="redo-btn" title={uiText("Redo (Ctrl+Y / Cmd+Shift+Z)")} onClick={handleRedoClick}>
            {uiText("↷ Redo")}
          </button>
          <button
            id="optimize-design-intent-btn"
            title={uiText("Optimize marked variables (V) to satisfy Requirements (all scenarios).")}
            onClick={handleOptimize}
            data-react-handled="1"
          >
            {uiText("Optimize")}
          </button>
        </div>

        <div className="button-group">
          <span className="button-group-label">{uiText("Analysis")}</span>
          <select
            id="analysis-select"
            style={{ minWidth: 180 }}
            data-react-handled="1"
            onChange={(event) => {
              const value = event.currentTarget.value;
              handleAnalysisSelect(value);
              event.currentTarget.value = '';
            }}
          >
            <option value="">{uiText("Select Analysis")}</option>
            <option value="spot-diagram">{uiText("Spot Diagram")}</option>
            <option value="spherical-aberration">{uiText("Spherical Aberration")}</option>
            <option value="astigmatism">{uiText("Astigmatism")}</option>
            <option value="distortion">{uiText("Distortion")}</option>
            <option value="distortion-grid">{uiText("Distortion Grid")}</option>
            <option value="magnification-chromatic-aberration">{uiText("Lateral Chromatic Aberration")}</option>
            <option value="integrated-aberration">{uiText("Integrated Aberration")}</option>
            <option value="transverse-aberration">{uiText("Transverse Aberration")}</option>
            <option value="opd-fan">{uiText("OPD Fan")}</option>
            <option value="opd">OPD</option>
            <option value="psf">PSF</option>
            <option value="multi-field-psf">{uiText("Multi-Field PSF")}</option>
            <option value="image-simulation">{uiText("Image Simulation")}</option>
            <option value="mtf">MTF</option>
            <option value="through-focus-spot">{uiText("Through-Focus Spot")}</option>
            <option value="through-focus-mtf">{uiText("Through-Focus MTF")}</option>
            <option value="field-mtf">{uiText("Field MTF")}</option>
          </select>
        </div>
      </div>
      )}

      <div style={{ display: "none" }}>
        <button
          id="open-spot-diagram-window-btn"
          title={uiText("Open Spot Diagram view")}
        >
          {uiText("Spot Diagram")}
        </button>
        <button
          id="open-spherical-aberration-window-btn"
          title={uiText("Open Spherical Aberration view")}
        >
          {uiText("Spherical Aberration")}
        </button>
        <button
          id="open-through-focus-spot-window-btn"
          title={uiText("Open Through-Focus Spot view")}
        >
          {uiText("Through-Focus Spot")}
        </button>
        <button
          id="open-through-focus-mtf-window-btn"
          title={uiText("Open Through-Focus MTF view")}
        >
          {uiText("Through-Focus MTF")}
        </button>
        <button
          id="open-field-mtf-window-btn"
          title={uiText("Open Field MTF view")}
        >
          {uiText("Field MTF")}
        </button>
        <button
          id="open-astigmatism-window-btn"
          title={uiText("Open Astigmatism view")}
        >
          {uiText("Astigmatism")}
        </button>
        <button
          id="open-distortion-window-btn"
          title={uiText("Open Distortion view")}
        >
          {uiText("Distortion")}
        </button>
        <button
          id="open-distortion-grid-window-btn"
          title={uiText("Open Distortion Grid view")}
        >
          {uiText("Distortion Grid")}
        </button>
        <button
          id="open-magnification-chromatic-aberration-window-btn"
          title={uiText("Open Lateral Chromatic Aberration view")}
        >
          {uiText("Lateral Chromatic Aberration")}
        </button>
        <button
          id="open-integrated-aberration-window-btn"
          title={uiText("Open Integrated Aberration view")}
        >
          {uiText("Integrated Aberration")}
        </button>
        <button
          id="open-transverse-aberration-window-btn"
          title={uiText("Open Transverse Aberration view")}
        >
          {uiText("Transverse Aberration")}
        </button>
        <button
          id="open-opd-fan-window-btn"
          title={uiText("Open Optical Path Difference Fan view")}
        >
          {uiText("Optical Path Difference Fan")}
        </button>
        <button
          id="open-opd-window-btn"
          title={uiText("Open Optical Path Difference view")}
        >
          {uiText("Optical Path Difference")}
        </button>
        <button
          id="open-psf-window-btn"
          title={uiText("Open Point Spread Function view")}
        >
          {uiText("Point Spread Function")}
        </button>
        <button
          id="open-multi-field-psf-window-btn"
          title={uiText("Open Multi-Field PSF view")}
        >
          {uiText("Multi-Field PSF")}
        </button>
        <button
          id="open-image-simulation-window-btn"
          title={uiText("Open Image Simulation view")}
        >
          {uiText("Image Simulation")}
        </button>
        <button
          id="open-mtf-window-btn"
          title={uiText("Open Modulation Transfer Function view")}
        >
          {uiText("Modulation Transfer Function")}
        </button>
      </div>
    </div>
  );
}
