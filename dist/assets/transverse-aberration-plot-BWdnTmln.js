import{aE as p}from"./ray-renderer-TdqtQEQH.js";import{a as m}from"./aberration-sheet-Dbx_zYqE.js";import{O as h}from"./optics-chart-Dt4rngFD.js";import"./table-configuration-8Dr5TWJs.js";import"./spectral-color-CrXEUDax.js";function f(t,n,e={}){const o=typeof t=="string"?document.getElementById(t):t;if(!o)throw new Error("Transverse aberration container missing");const r=m({transverse:n,objectRows:e.objectRows,limit:e.fixedScaleMm});if(!r.traces.length)throw new Error("No transverse fan samples");return typeof t=="string"&&v(n,t),h.render(o,r.traces,r.layout)}function F(t,n="transverse-aberration-container",e=document){console.log("🔄 従来形式の横収差図表示（OpticsChart版へ変換）");const o=u(t);f(e.getElementById(n),o,{})}function u(t){console.log("🔄 データ変換開始:",t);const n={fieldSettings:t.fieldSettings||[],wavelength:t.wavelength||.5876,targetSurface:t.targetSurface||0,stopSurface:t.stopSurface||0,stopRadius:t.stopRadius||5,isFiniteSystem:t.isFiniteSystem||!1,meridionalData:[],sagittalData:[],metadata:t.metadata||{}};return t.meridionalData&&(console.log("🔄 メリジオナルデータ変換:",t.meridionalData),console.log(`🔄 メリジオナルデータ配列長: ${t.meridionalData.length}`),console.log(`🔄 fieldSettings配列長: ${t.fieldSettings.length}`),t.meridionalData.forEach((e,o)=>{const r=t.fieldSettings[o]||{displayName:`Field ${o+1}`};if(console.log(`🔍 Field ${o}: fieldSetting =`,r),console.log(`🔍 Field ${o}: data.points length = ${e.points?e.points.length:"undefined"}`),e.points&&e.points.length>0){console.log(`🔍 Field ${o} メリジオナル sample points:`,e.points.slice(0,3));const i=e.points.map(a=>a.transverseAberration);if(console.log(`🔍 Field ${o} メリジオナル収差値範囲: [${Math.min(...i).toFixed(6)}, ${Math.max(...i).toFixed(6)}]`),o>0){const a=t.meridionalData[o-1];if(a&&a.points&&a.points.length>0){const s=e.points[0],l=a.points[0],d=s.pupilCoordinate===l.pupilCoordinate&&s.transverseAberration===l.transverseAberration;console.log(`🔍 Field ${o} vs Field ${o-1} データ同一: ${d}`),d&&(console.log(`❌ Field ${o}: 収差データが前のフィールドと同一です！`),console.log(`   Current field angle: ${r.fieldAngle}°`),console.log(`   Previous field angle: ${t.fieldSettings[o-1]?.fieldAngle}°`),console.log(`   Current aberration: ${s.transverseAberration}`),console.log(`   Previous aberration: ${l.transverseAberration}`))}}}n.meridionalData.push({fieldSetting:r,rayType:"meridional",points:e.points?e.points.map(i=>({pupilCoordinate:i.pupilCoordinate||i.normalizedPupilCoord||i.pupilCoord||0,transverseAberration:i.transverseAberration||0,actualCoordinate:{x:i.imageX||0,y:i.imageY||0},chiefReference:{x:0,y:0}})):[],hasOffset:e.hasOffset||!1,zeroAberrationPosition:e.zeroAberrationPosition||null,offsetMethod:e.offsetMethod||"none"})})),t.sagittalData&&(console.log("🔄 サジタルデータ変換:",t.sagittalData),console.log(`🔄 サジタルデータ配列長: ${t.sagittalData.length}`),t.sagittalData.forEach((e,o)=>{const r=t.fieldSettings[o]||{displayName:`Field ${o+1}`};if(console.log(`🔍 Field ${o}: サジタル fieldSetting =`,r),console.log(`🔍 Field ${o}: サジタル data.points length = ${e.points?e.points.length:"undefined"}`),e.points&&e.points.length>0){console.log(`🔍 Field ${o} サジタル sample points:`,e.points.slice(0,3));const i=e.points.map(a=>a.transverseAberration);if(console.log(`🔍 Field ${o} サジタル収差値範囲: [${Math.min(...i).toFixed(6)}, ${Math.max(...i).toFixed(6)}]`),o>0){const a=t.sagittalData[o-1];if(a&&a.points&&a.points.length>0){const s=e.points[0],l=a.points[0],d=s.pupilCoordinate===l.pupilCoordinate&&s.transverseAberration===l.transverseAberration;console.log(`🔍 Field ${o} vs Field ${o-1} サジタルデータ同一: ${d}`),d&&(console.log(`❌ Field ${o}: サジタル収差データが前のフィールドと同一です！`),console.log(`   Current field angle: ${r.fieldAngle}°`),console.log(`   Previous field angle: ${t.fieldSettings[o-1]?.fieldAngle}°`),console.log(`   Current aberration: ${s.transverseAberration}`),console.log(`   Previous aberration: ${l.transverseAberration}`))}}}n.sagittalData.push({fieldSetting:r,rayType:"sagittal",points:e.points?e.points.map(i=>({pupilCoordinate:i.pupilCoordinate||i.normalizedPupilCoord||i.pupilCoord||0,transverseAberration:i.transverseAberration||0,actualCoordinate:{x:i.imageX||0,y:i.imageY||0},chiefReference:{x:0,y:0}})):[],hasOffset:e.hasOffset||!1,zeroAberrationPosition:e.zeroAberrationPosition||null,offsetMethod:e.offsetMethod||"none"})})),console.log("✅ データ変換完了:",n),n}function C(t){console.log("🚀 新しいウィンドウで横収差図を表示します");const n=window.open("","_blank","width=1200,height=800,resizable=yes,scrollbars=yes");if(!n){console.error("❌ ポップアップウィンドウを開けませんでした。ポップアップブロッカーを確認してください。"),alert("ポップアップウィンドウを開けませんでした。ブラウザのポップアップブロッカーを無効にしてください。");return}n.document.title="Transverse Aberration Plot",p(n),n.document.body.style.backgroundColor="var(--ui-bg, #f0f0f0)",n.document.body.style.margin="0",n.document.body.style.padding="0";const e=n.document.createElement("div");return e.style.cssText="height:100vh;overflow:auto",n.document.body.append(e),f(e,t)}function v(t,n){let e=document.getElementById(n+"-info");if(!e){const i=document.getElementById(n);if(i&&i.parentNode)e=document.createElement("div"),e.id=n+"-info",e.style.cssText=`
                margin-top: 15px;
                padding: 15px;
                background-color: #f8f9fa;
                border: 1px solid #dee2e6;
                border-radius: 5px;
                font-family: Arial, sans-serif;
                font-size: 14px;
            `,i.parentNode.insertBefore(e,i.nextSibling);else return}const o=b(t),r=`
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 15px;">
            <div>
                <h4 style="margin: 0 0 10px 0; color: #495057;">Calculation Settings</h4>
                <div style="font-size: 13px; line-height: 1.5;">
                    <div><strong>System Type:</strong> ${t.isFiniteSystem?"Finite":"Infinite"}</div>
                    <div><strong>Wavelength:</strong> ${t.wavelength} μm</div>
                    <div><strong>Evaluation Surface:</strong> ${t.targetSurface+1}</div>
                    <div><strong>Stop Surface:</strong> ${t.stopSurface+1}</div>
                    <div><strong>Object Count:</strong> ${t.fieldSettings.length}</div>
                </div>
            </div>
            
            <div>
                <h4 style="margin: 0 0 10px 0; color: #495057;">Meridional Statistics</h4>
                <div style="font-size: 13px; line-height: 1.5;">
                    <div><strong>Max Aberration:</strong> ${(o.meridional.maxAberration*1e3).toFixed(3)} μm</div>
                    <div><strong>RMS Aberration:</strong> ${(o.meridional.rmsAberration*1e3).toFixed(3)} μm</div>
                    <div><strong>Data Points:</strong> ${o.meridional.totalPoints}</div>
                </div>
            </div>
            
            <div>
                <h4 style="margin: 0 0 10px 0; color: #495057;">Sagittal Statistics</h4>
                <div style="font-size: 13px; line-height: 1.5;">
                    <div><strong>Max Aberration:</strong> ${(o.sagittal.maxAberration*1e3).toFixed(3)} μm</div>
                    <div><strong>RMS Aberration:</strong> ${(o.sagittal.rmsAberration*1e3).toFixed(3)} μm</div>
                    <div><strong>Data Points:</strong> ${o.sagittal.totalPoints}</div>
                </div>
            </div>
        </div>
        
        <div style="margin-top: 15px; padding-top: 15px; border-top: 1px solid #dee2e6;">
            <h4 style="margin: 0 0 10px 0; color: #495057;">Field Details</h4>
            <div style="font-size: 12px; max-height: 120px; overflow-y: auto;">
                ${t.fieldSettings.map((i,a)=>{const s=t.meridionalData[a],l=t.sagittalData[a],d=s&&s.points.length>0?(Math.max(...s.points.map(c=>Math.abs(c.transverseAberration)))*1e3).toFixed(3):"N/A",g=l&&l.points.length>0?(Math.max(...l.points.map(c=>Math.abs(c.transverseAberration)))*1e3).toFixed(3):"N/A";return`
                        <div style="margin-bottom: 5px;">
                            <strong>${i.displayName}:</strong> 
                            M=${d}μm (${s?s.points.length:0} pts), 
                            S=${g}μm (${l?l.points.length:0} pts)
                        </div>
                    `}).join("")}
            </div>
        </div>
    `;e.innerHTML=r}function b(t){const n={meridional:{maxAberration:0,rmsAberration:0,totalPoints:0},sagittal:{maxAberration:0,rmsAberration:0,totalPoints:0}};let e=[];t.meridionalData.forEach(r=>{r.points&&r.points.forEach(i=>{isNaN(i.transverseAberration)||e.push(i.transverseAberration)})}),e.length>0&&(n.meridional.maxAberration=Math.max(...e.map(Math.abs)),n.meridional.rmsAberration=Math.sqrt(e.reduce((r,i)=>r+i*i,0)/e.length),n.meridional.totalPoints=e.length);let o=[];return t.sagittalData.forEach(r=>{r.points&&r.points.forEach(i=>{isNaN(i.transverseAberration)||o.push(i.transverseAberration)})}),o.length>0&&(n.sagittal.maxAberration=Math.max(...o.map(Math.abs)),n.sagittal.rmsAberration=Math.sqrt(o.reduce((r,i)=>r+i*i,0)/o.length),n.sagittal.totalPoints=o.length),n}function M(t={}){return{...{width:1e3,height:600,title:"横収差図",showLegend:!0,gridLines:!0,colors:["#1f77b4","#ff7f0e","#2ca02c","#d62728","#9467bd","#8c564b","#e377c2","#7f7f7f","#bcbd22","#17becf"]},...t}}function w(t,n="transverse_aberration.csv"){try{let e=`Field,RayType,PupilCoordinate,TransverseAberration_microns,ActualX,ActualY,ChiefX,ChiefY
`;t.meridionalData.forEach(a=>{a.points.forEach(s=>{e+=`"${a.fieldSetting.displayName}",Meridional,${s.pupilCoordinate},${(s.transverseAberration*1e3).toFixed(3)},${s.actualCoordinate.x},${s.actualCoordinate.y},${s.chiefReference.x},${s.chiefReference.y}
`})}),t.sagittalData.forEach(a=>{a.points.forEach(s=>{e+=`"${a.fieldSetting.displayName}",Sagittal,${s.pupilCoordinate},${(s.transverseAberration*1e3).toFixed(3)},${s.actualCoordinate.x},${s.actualCoordinate.y},${s.chiefReference.x},${s.chiefReference.y}
`})});const o=new Blob([e],{type:"text/csv;charset=utf-8;"}),r=document.createElement("a"),i=URL.createObjectURL(o);r.setAttribute("href",i),r.setAttribute("download",n),r.style.visibility="hidden",document.body.appendChild(r),r.click(),document.body.removeChild(r),console.log(`✅ 横収差データをCSVエクスポート: ${n}`)}catch(e){console.error("❌ CSVエクスポートエラー:",e)}}export{M as createTransverseAberrationPlotOptions,w as exportTransverseAberrationToCSV,f as plotTransverseAberration,F as plotTransverseAberrationDiagram,C as showTransverseAberrationInNewWindow};
