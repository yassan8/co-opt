import { parseFile } from '../../data/glass-import';
self.onmessage = async ({ data }) => {
  try {
    self.postMessage({ rows: await parseFile(data.name, new Uint8Array(data.buffer), data.options) });
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
