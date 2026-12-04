import { uiText } from '../shared/ui-language';
import React, { useState } from 'react';
import { reflectiveGratingResponse, reflectionGratingAngles, type ReflectiveGratingProfile, type ReflectionGratingLayout } from '../../analysis/grating-response.ts';
import { createReflectionGratingSetup, gratingSetupDocument } from '../../analysis/grating-setups.ts';

export function GratingProfileEditor({ profile, onChange, density, wavelength, minWavelength, maxWavelength, order }: {
  profile: ReflectiveGratingProfile; onChange: (next: ReflectiveGratingProfile) => void;
  density: number; wavelength: number; minWavelength: number; maxWavelength: number; order: number;
}) {
  const [layout, setLayout] = useState<ReflectionGratingLayout>('littrow');
  const [incidence, setIncidence] = useState(30);
  const [error, setError] = useState('');
  const edit = (values: Partial<ReflectiveGratingProfile>) => onChange({ ...profile, ...values });
  let preview: React.ReactNode = null;
  try {
    const angles = reflectionGratingAngles(layout, density, wavelength, order, incidence);
    const cosine = Math.cos(angles.incidenceAngleDeg * Math.PI / 180);
    const rows = [...new Set([minWavelength, wavelength, maxWavelength])].map(nm => {
      const sine = order * nm * 1e-6 * density - Math.sin(angles.incidenceAngleDeg * Math.PI / 180);
      const response = reflectiveGratingResponse(profile, nm, order, density, cosine);
      return <tr key={nm}><td>{nm.toFixed(1)}</td><td>{Math.abs(sine) <= 1 ? (Math.asin(sine) * 180 / Math.PI).toFixed(2) : 'Evanescent'}</td><td>{(Math.abs(sine) <= 1 ? response.power * 100 : 0).toFixed(2)}%</td></tr>;
    });
    preview = <><p>{uiText("Fixed α =")} {angles.incidenceAngleDeg.toFixed(3)}{uiText("° · design β =")} {angles.diffractionAngleDeg.toFixed(3)}{uiText("°. Preview is for this template, not the current part pose.")}</p>
      <table className="grating-profile-preview"><thead><tr><th>λ (nm)</th><th>β (deg)</th><th>{uiText("Single-pass η")}</th></tr></thead><tbody>{rows}</tbody></table></>;
  } catch (caught) { preview = <p role="status">{(caught as Error).message}</p>; }
  const download = () => {
    try {
      const config = createReflectionGratingSetup({ layout, wavelengthNm: wavelength, densityLinesPerMm: density, order, incidenceAngleDeg: incidence, profile, minWavelengthNm: minWavelength, maxWavelengthNm: maxWavelength });
      const url = URL.createObjectURL(new Blob([JSON.stringify(gratingSetupDocument([config]), null, 2)], { type: 'application/json' }));
      const anchor = document.createElement('a'); anchor.href = url; anchor.download = `Reflection_Grating_${layout}_${profile.kind}.json`; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000); setError('');
    } catch (caught) { setError((caught as Error).message); }
  };
  return <div className="grating-profile-editor">
    <label>{uiText("Reflective groove shape")}<select value={profile.kind} onChange={e => edit({ kind: e.target.value as ReflectiveGratingProfile['kind'] })}><option value="rectangular">{uiText("Rectangular relief · default 50% duty")}</option><option value="blazed">{uiText("Blazed sawtooth")}</option></select></label>
    {profile.kind === 'rectangular' ? <div className="broadband-settings__pair">
      <label>{uiText("Recess duty (%)")}<input type="number" min="0.1" max="99.9" step="any" value={profile.dutyCycle * 100} onChange={e => edit({ dutyCycle: Number(e.target.value) / 100 })} /></label>
      <label>{uiText("Recess depth (µm)")}<input type="number" min="0" step="any" value={profile.depthUm} onChange={e => edit({ depthUm: Number(e.target.value) })} /></label>
    </div> : <label>{uiText("Signed blaze angle (deg)")}<input type="number" min="-88.9" max="88.9" step="any" value={profile.blazeAngleDeg} onChange={e => edit({ blazeAngleDeg: Number(e.target.value) })} /></label>}
    <label>{uiText("Substrate power reflectivity (0–1)")}<input type="number" min="0" max="1" step="any" value={profile.reflectivity} onChange={e => edit({ reflectivity: Number(e.target.value) })} /></label>
    <p><b>{uiText("Scalar approximation, not RCWA.")}</b> {uiText("A thin reflective phase screen gives wavelength/angle-dependent efficiency and phase. It replaces the fixed efficiency. Polarization, facet shadowing and coating dispersion are not solved. At wavelength-scale periods or large angles, use matched measured data / a rigorous solver for quantitative accuracy.")}</p>
    <details><summary>{uiText("New Littrow / Littman layout")}</summary>
      <label>{uiText("Passive optical layout")}<select value={layout} onChange={e => setLayout(e.target.value as ReflectionGratingLayout)}><option value="littrow">{uiText("Littrow · one grating encounter")}</option><option value="littman">{uiText("Littman–Metcalf · grating–mirror–grating")}</option></select></label>
      {layout === 'littman' ? <label>{uiText("Design incidence α (deg)")}<input type="number" min="-89" max="89" value={incidence} onChange={e => setIncidence(Number(e.target.value))} /></label> : null}
      <p>{uiText("Uses Source reference wavelength and band above, and selected order (±1). α and β are signed from the grating normal; mλ/d = sinα + sinβ. No wavelength-by-wavelength realignment.")}</p>
      {preview}
      <button type="button" onClick={download}>{uiText("Download new grating layout JSON")}</button>
      <p>{uiText("Load the downloaded JSON through File. Existing optics are unchanged. This passive return-path template measures throughput and dispersion, not laser oscillation or surface-height accuracy. Broadband rays may miss the finite Camera.")}</p>
      {error ? <p role="alert">{error}</p> : null}
    </details>
  </div>;
}
