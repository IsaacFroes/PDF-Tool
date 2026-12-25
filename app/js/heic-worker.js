// Decodes a HEIC or HEIF image with libheif, compiled to WebAssembly (see heic.js). It runs in
// a worker of its own: it takes a moment, and the memory it needs goes when the worker ends.
// Given the file's bytes (an ArrayBuffer), it answers { width, height, data }, data being the
// pixels as RGBA, turned and mirrored as the file says to show them; or { error }.

importScripts('../vendor/libheif/libheif.js');

// libheif decodes in a timer of its own, out of reach of the catch below: what fails there
// has to be answered too, or the page would wait for ever.
self.addEventListener('unhandledrejection', (event) => {
  event.preventDefault();
  self.postMessage({ error: String(event.reason?.message ?? event.reason) });
});
self.addEventListener('error', (event) => {
  event.preventDefault();
  self.postMessage({ error: String(event.message) });
});

self.onmessage = async ({ data: bytes }) => {
  try {
    const wasmBinary = await (await fetch('../vendor/libheif/libheif.wasm')).arrayBuffer();
    const heif = libheif({ wasmBinary });
    if (!heif.calledRun) await new Promise((resolve) => (heif.onRuntimeInitialized = resolve));

    const images = new heif.HeifDecoder().decode(new Uint8Array(bytes));
    // A file can hold several images (bursts, depth maps): the one to show is the primary one.
    const image = images.find((i) => i.is_primary()) ?? images[0];
    if (!image) throw new Error('No image in the file');
    const width = image.get_width();
    const height = image.get_height();
    const pixels = { data: new Uint8ClampedArray(width * height * 4), width, height };
    if (!(await new Promise((resolve) => image.display(pixels, resolve)))) throw new Error('The image couldn’t be decoded');
    self.postMessage({ width, height, data: pixels.data.buffer }, [pixels.data.buffer]);
  } catch (err) {
    self.postMessage({ error: String(err?.message ?? err) });
  }
};
