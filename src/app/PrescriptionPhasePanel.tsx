import { useState } from 'react';
import type { Configuration } from '../../data/table-configuration';
import { interferometerIndex, summarizeInterferometerWavelength } from '../../analysis/interferometer-prescription-trace';
import { calculatePrescriptionSlitRoundTrip, projectReturnSlitToCamera } from '../../analysis/prescription-slit-diffraction';
import { uiText } from '../shared/ui-language';

type Prescription = NonNullable<Configuration['interferometerPrescription']>;

export function PrescriptionPhasePanel({ prescription }: { prescription: Prescription }) {
  const [wavelengthNm, setWavelengthNm] = useState(550);
  const [sample, setSample] = useState<{
    wavelengthNm: number;
    routes: ReturnType<typeof summarizeInterferometerWavelength>;
    slitResult?: { magnification: number; accepted: number; points: number };
  }>();
  const [error, setError] = useState('');
  const run = () => {
    try {
      const routes = summarizeInterferometerWavelength(prescription.design, wavelengthNm, prescription.airIndex);
      const slitRoute = routes.findIndex(route => route.slitSurfaces.length === 2);
      let slitResult;
      if (slitRoute >= 0) {
        const route = prescription.design.routes[slitRoute];
        const index = interferometerIndex(prescription.airIndex);
        const slit = calculatePrescriptionSlitRoundTrip(route, wavelengthNm, index);
        const y = Array.from({ length: 41 }, (_, i) => (i - 20) / 4);
        const project = projectReturnSlitToCamera(route, prescription.design.detectorSurface, wavelengthNm, index, slit, y);
        const camera = project(slit.reflected);
        slitResult = { magnification: slit.magnification, accepted: camera.real.filter((re, i) => re !== 0 || camera.imag[i] !== 0).length,
          points: camera.real.length };
      }
      setSample({ wavelengthNm, routes, slitResult });
      setError('');
    } catch (cause) {
      setSample(undefined);
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };
  return <details>
    <summary>{uiText('Prescription phase check')}</summary>
    <label>{uiText('Wavelength')} (nm) <input type="number" min="1" value={wavelengthNm}
      onChange={event => setWavelengthNm(Number(event.target.value))} /></label>
    <button type="button" onClick={run}>{uiText('Compute phase')}</button>
    {error && <p role="alert">{error}</p>}
    {sample && <table><caption>{sample.wavelengthNm} nm · {uiText('Chief ray and meridional exit pupil')}</caption>
      <thead><tr><th>{uiText('Optical route')}</th><th>Y (mm)</th><th>OPL (mm)</th><th>{uiText('Phase cycles')}</th>
        <th>{uiText('Valid pupil samples')}</th><th>{uiText('Slit faces')}</th></tr></thead>
      <tbody>{sample.routes.map(route => <tr key={route.setting}>
        <th scope="row">Z{route.setting}</th>
        <td>{route.nominalChief?.y.toFixed(6) ?? '—'}</td>
        <td>{route.nominalChief?.oplMm.toFixed(9) ?? '—'}</td>
        <td>{route.nominalChief?.phaseCycles.toFixed(6) ?? '—'}</td>
        <td>{route.complexPupil ? `${route.complexPupil.filter(point => point.opdMm !== null).length}/${route.complexPupil.length}` : '—'}</td>
        <td>{route.slitSurfaces.map(id => `S${id}`).join(', ') || '—'}</td>
      </tr>)}</tbody>
    </table>}
    {sample?.slitResult && <p>{uiText('Scalar slit round trip · camera line')} · {uiText('Magnification')} {sample.slitResult.magnification.toFixed(4)}× ·
      {' '}{sample.slitResult.accepted}/{sample.slitResult.points} {uiText('Valid samples')}</p>}
  </details>;
}
