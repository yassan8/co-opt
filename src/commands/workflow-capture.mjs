// Keep the numeric type and shape of large arrays while crossing the WebView IPC.
function encode(array, shape) {
  const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
  if (typeof bytes.toBase64 === 'function') {
    return {__cooptBinary:1, dtype:array.constructor.name, shape, base64:bytes.toBase64()};
  }
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 24576) {
    chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
  }
  return {__cooptBinary:1, dtype:array.constructor.name, shape, base64:chunks.join('')};
}

export function captureValue(value) {
  if (value == null || typeof value !== 'object') return value;
  if (ArrayBuffer.isView(value) && typeof value.length === 'number') {
    return value.length < 1024 ? Array.from(value) : encode(value, [value.length]);
  }
  if (typeof ImageData !== 'undefined' && value instanceof ImageData) {
    return {width:value.width, height:value.height, rgba:encode(value.data, [value.height,value.width,4])};
  }
  if (Array.isArray(value)) {
    const columns=value[0]?.length;
    if (Number.isSafeInteger(columns) && columns>0 && columns*value.length>=4096 &&
        value.every(row=>Array.isArray(row) && row.length===columns && row.every(n=>typeof n==='number'))) {
      const matrix=new Float64Array(value.length*columns);
      value.forEach((row,index)=>matrix.set(row,index*columns));
      return encode(matrix,[value.length,columns]);
    }
    if (value.length>=4096 && value.every(n=>typeof n==='number')) return encode(Float64Array.from(value),[value.length]);
    return value.map(captureValue);
  }
  return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,captureValue(item)]));
}
