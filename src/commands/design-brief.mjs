export const designBriefExample = '第1面のA3とA5だけを動かして、550 nm・Field 1の波面RMSを下げ、焦点距離の変化は±0.1 mm以内';

export function looksLikeDesignBrief(text) {
  return typeof text === 'string' && /^\s*[「『]?\s*第\s*[0-9０-９]+\s*面/.test(text);
}

// Match the entire brief. An unrecognised qualifier can change the design contract.
export function parseDesignBrief(text) {
  const input = String(text ?? '').normalize('NFKC').trim().replace(/^[「『]|[」』]$/g,'')
    .replace(/\s+/g,'').replace(/[。.]$/,'');
  const match = /^第(\d+)面のA3(?:と|・)A5(?:だけ|のみ)を(?:動かして|動かし|可変にして)[、,]?(\d+(?:\.\d+)?)nm[・、,]?Field(\d+)の波面RMSを(?:下げて|下げる|下げ|低減して|低減し)[、,]?(?:有効)?焦点距離の変化(?:は|を)±(\d+(?:\.\d+)?)mm以内(?:に(?:して|する|してください))?$/i.exec(input);
  if (!match) throw Error('設計指示を解釈できません。対応する例: '+designBriefExample);
  const surface = Number(match[1]), wavelengthNm = Number(match[2]), field = Number(match[3]), toleranceMm = Number(match[4]);
  if (!Number.isSafeInteger(surface) || surface < 1 || !Number.isSafeInteger(field) || field < 1 ||
      !Number.isFinite(wavelengthNm) || wavelengthNm <= 0 || !Number.isFinite(toleranceMm)) throw Error('面、波長、画角、許容差を確認してください。');
  return {surface, coefficients:['A3','A5'], wavelengthNm, field, objective:'minimizeWavefrontRms', constraint:'effectiveFocalLengthChange', toleranceMm};
}
