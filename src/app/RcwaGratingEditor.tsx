import { uiText } from '../shared/ui-language';
import React, { useState } from 'react';
import type { OpticalMaterial } from '../../analysis/metal-optical-constants.ts';
import { rcwaInWorker } from '../../analysis/rcwa-client.ts';
import { validateRcwa, type RcwaGrating, type RcwaResult } from '../../analysis/rcwa-grating.ts';

function MaterialEditor({label,material,onChange}:{label:string;material:OpticalMaterial;onChange:(m:OpticalMaterial)=>void}) {
  const [text,setText]=useState(material.model==='nk-table'?material.points.map(p=>`${p.wavelengthNm}, ${p.n}, ${p.k}`).join('\n'):''),[error,setError]=useState('');
  return <fieldset><legend>{label}</legend>
    <label>{uiText("Optical constants")}<select value={material.model} onChange={e=>{setError('');onChange(e.target.value==='nk-table'?{model:'nk-table',points:[],provenance:''}:e.target.value==='constant'?{model:'constant',n:1.5,k:0}:{model:e.target.value as 'Al-LD'|'Au-LD'|'Ag-LD'});}}>
      <option value="Al-LD">{uiText("Al · Rakić LD dispersion")}</option><option value="Au-LD">{uiText("Au · Rakić LD dispersion")}</option><option value="Ag-LD">{uiText("Ag · Rakić LD dispersion")}</option><option value="nk-table">{uiText("Measured n/k table")}</option><option value="constant">{uiText("Constant n/k · explicit assumption")}</option>
    </select></label>
    {material.model==='constant'?<div className="broadband-settings__pair"><label>n<input type="number" step="any" value={material.n} onChange={e=>onChange({...material,n:Number(e.target.value)})}/></label><label>k<input type="number" step="any" min="0" value={material.k} onChange={e=>onChange({...material,k:Number(e.target.value)})}/></label></div>:null}
    {material.model==='nk-table'?<><label>{uiText("Wavelength nm, n, k")}<textarea rows={4} value={text} onChange={e=>{const value=e.target.value;setText(value);try{const points=value.trim().split(/\r?\n/).filter(s=>s.trim()&&!s.trim().startsWith('#')).map(s=>{const v=s.trim().split(/[,;\s]+/).map(Number);if(v.length!==3||v.some(n=>!Number.isFinite(n)))throw Error('Enter three numeric columns.');return {wavelengthNm:v[0],n:v[1],k:v[2]};});onChange({...material,points});setError('');}catch(err){onChange({...material,points:[]});setError(String((err as Error).message));}}}/></label><label>{uiText("Data source / film preparation")}<input value={material.provenance} onChange={e=>onChange({...material,provenance:e.target.value})}/></label></>:null}
    {error?<p role="alert">{error}</p>:null}
  </fieldset>;
}
export function RcwaGratingEditor({value,onChange,density,minNm,maxNm,centerNm,order}:{value:RcwaGrating;onChange:(g:RcwaGrating)=>void;density:number;minNm:number;maxNm:number;centerNm:number;order:number}) {
  const [angle,setAngle]=useState(0),[busy,setBusy]=useState(false),[status,setStatus]=useState(''),[rows,setRows]=useState<Array<{nm:number;te:RcwaResult;tm:RcwaResult}>>([]);
  const [previewKey,setPreviewKey]=useState('');
  const currentKey=JSON.stringify({value,density,minNm,maxNm,centerNm,angle,order});
  const edit=(p:Partial<RcwaGrating>)=>{onChange({...value,...p});setRows([]);setStatus('');};
  const preview=async()=>{
    setBusy(true);setRows([]);setPreviewKey(currentKey);try{
      validateRcwa(value);
      if(!Number.isInteger(order)||Math.abs(order)>value.halfOrders)throw new Error('Preview order must be an integer within the configured ±N orders.');
      const wavelengths=[...new Set([minNm,centerNm,maxNm])].sort((a,b)=>a-b),next=[];
      for(const nm of wavelengths){setStatus(`Checking ${nm.toFixed(1)} nm · TE and TM…`);const te=await rcwaInWorker({grating:{...value,polarization:'TE'},wavelengthNm:nm,densityLinesPerMm:density,incidenceDeg:angle});const tm=await rcwaInWorker({grating:{...value,polarization:'TM'},wavelengthNm:nm,densityLinesPerMm:density,incidenceDeg:angle});next.push({nm,te,tm});setRows([...next]);}
      setStatus('Preview complete. The trace uses each ray’s actual signed incidence, not this preview angle. Check the full band by running and refining source spectral samples.');
    }catch(e){setStatus((e as Error).message);}finally{setBusy(false);}
  };
  return <div className="rcwa-editor"><h3>{uiText("RCWA · reflective grating")}</h3><fieldset disabled={busy}>
    <p><b>{uiText("1-D reflective RCWA · in-plane TE/TM")}</b>{uiText(". Grooves are etched into a finite film on a flat substrate. Film thickness is crest-to-substrate; groove depth cannot exceed it. This is not a conformal coating or a protected-metal stack.")}</p>
    <div className="rcwa-editor__grid"><section><h4>{uiText("1 · Groove & film")}</h4>
    <label>{uiText("Profile")}<select value={value.profile} onChange={e=>edit({profile:e.target.value as RcwaGrating['profile']})}><option value="rectangular">{uiText("Rectangular relief")}</option><option value="blazed">{uiText("Sawtooth blaze · sliced")}</option></select></label>
    <div className="broadband-settings__pair"><label>{uiText("Groove depth (µm)")}<input type="number" min="0" step="any" value={value.depthUm} onChange={e=>edit({depthUm:Number(e.target.value)})}/></label><label>{uiText("Film thickness (µm)")}<input type="number" min="0" step="any" value={value.filmThicknessUm} onChange={e=>edit({filmThicknessUm:Number(e.target.value)})}/></label></div>
    {value.profile==='rectangular'?<label>{uiText("Recess duty (%)")}<input type="number" min="0" max="100" value={100*value.dutyCycle} onChange={e=>edit({dutyCycle:Number(e.target.value)/100})}/></label>:<><label>{uiText("Blaze direction")}<select value={value.blazeDirection} onChange={e=>edit({blazeDirection:Number(e.target.value) as 1|-1})}><option value="1">{uiText("Depth increases along dispersion +X")}</option><option value="-1">{uiText("Depth decreases along dispersion +X")}</option></select></label><p>{uiText("Blaze angle:")} {(Math.atan(value.depthUm*density/1000)*180/Math.PI).toFixed(3)}°</p></>}
    <MaterialEditor key={`film-${value.film.model}`} label={uiText("Grooved film")} material={value.film} onChange={film=>edit({film})}/>
    </section><section><h4>{uiText("2 · Substrate & polarization")}</h4>
    <MaterialEditor key={`substrate-${value.substrate.model}`} label={uiText("Semi-infinite substrate")} material={value.substrate} onChange={substrate=>edit({substrate})}/>
    <p>{uiText("LD presets are bulk-material fits, not measured coating data (248–6199 nm). Au/Ag interband structure can require measured n/k. Oxide, roughness and protection layers are not included. Tables stop outside their measured band.")}</p>
    <label>{uiText("Incident polarization assumption")}<select value={value.polarization} onChange={e=>edit({polarization:e.target.value as 'TE'|'TM'})}><option value="TE">{uiText("TE · electric field parallel to grooves")}</option><option value="TM">{uiText("TM · magnetic field parallel to grooves")}</option></select></label>
    <p>{uiText("Coherent propagation uses this pure polarization. Other components retain their existing scalar R/T; this is not a full-system Jones solver. Conical incidence or mixed grating polarization bases stop the run. Unpolarized efficiency below is (ηTE + ηTM)/2, never an amplitude average.")}</p>
    </section><section><h4>{uiText("3 · Accuracy check")}</h4>
    <div className="broadband-settings__pair"><label>{uiText("Half-orders N")}<input type="number" min="1" max="25" step="1" value={value.halfOrders} onChange={e=>edit({halfOrders:Number(e.target.value)})}/></label><label>{uiText("Blaze slices")}<input type="number" min="1" max="64" step="1" value={value.slices} onChange={e=>edit({slices:Number(e.target.value)})}/></label></div>
    <label>{uiText("Convergence tolerance (absolute complex amplitude)")}<input type="number" min="0.00001" max="0.05" step="0.001" value={value.tolerance} onChange={e=>edit({tolerance:Number(e.target.value)})}/></label>
    <p>{uiText("Solves 2N+1 Fourier orders, then N+2 and twice the blaze slices. Unconverged results are not used in Camera propagation. A two-resolution comparison is a numerical check, not an experimental accuracy guarantee.")}</p>
    <p>{uiText("R sums reflected orders; T is flux entering the semi-infinite substrate; A = 1−R−T is film absorption. Only reflected orders are routed to the Camera.")}</p>
    <label>{uiText("Preview signed incidence (deg)")}<input type="number" min="-89" max="89" step="any" value={angle} onChange={e=>{setAngle(Number(e.target.value));setRows([]);}}/></label>
    <button type="button" onClick={preview}>{uiText("Check TE / TM efficiency & convergence")}</button>
    </section></div>
  </fieldset>{status&&previewKey===currentKey?<p role="status">{status}</p>:null}
    {rows.length&&previewKey===currentKey?<div className="rcwa-editor__results"><table className="grating-profile-preview"><caption>{uiText("Preview order")} {order} {uiText("· power fractions")}</caption><thead><tr><th>nm</th><th>η TE</th><th>η TM</th><th>{uiText("Unpolarized")}</th><th>TE R / T / A</th><th>TM R / T / A</th><th>{uiText("Δ complex · TE / TM")}</th><th>{uiText("Convergence")}</th></tr></thead><tbody>{rows.map(({nm,te,tm})=>{const a=te.orders.find(o=>o.order===order)?.efficiency??0,b=tm.orders.find(o=>o.order===order)?.efficiency??0;return <tr key={nm}><td>{nm.toFixed(1)}</td><td>{a.toFixed(4)}</td><td>{b.toFixed(4)}</td><td>{((a+b)/2).toFixed(4)}</td><td>{[te.reflectance,te.transmittance,te.absorptance].map(v=>v.toFixed(4)).join(' / ')}</td><td>{[tm.reflectance,tm.transmittance,tm.absorptance].map(v=>v.toFixed(4)).join(' / ')}</td><td>{te.convergenceError?.toExponential(2)} / {tm.convergenceError?.toExponential(2)}</td><td>{te.converged&&tm.converged?uiText("Passed"):'Not converged'}</td></tr>;})}</tbody></table></div>:null}
  </div>;
}
