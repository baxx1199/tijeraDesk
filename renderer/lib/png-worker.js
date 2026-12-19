// Encodes raw RGBA pixels to PNG off the main thread, so several images compress at once
// (canvas.toBlob on the page did one at a time and was the slowest part of exporting subtitles).
self.onmessage = async e => {
  const { id, w, h, buf } = e.data;
  try {
    const c = new OffscreenCanvas(w, h);
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(buf), w, h), 0, 0);
    const out = await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer();
    self.postMessage({ id, out }, [out]);
  } catch (err) {
    self.postMessage({ id, error: String(err && err.message || err) });
  }
};
