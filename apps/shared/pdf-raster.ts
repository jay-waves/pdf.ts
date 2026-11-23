import type { PageRenderRaster } from '@embedpdf/engine-core/runtime';

/** Reuse packed RGBA bytes, repacking only rows with padding. */
export function rasterImageData(raster: Pick<PageRenderRaster, 'data' | 'width' | 'height' | 'stride'>) {
  const rowBytes = raster.width * 4;
  let pixels: Uint8ClampedArray<ArrayBuffer>;
  if (raster.stride === rowBytes) pixels = new Uint8ClampedArray(raster.data, 0, rowBytes * raster.height);
  else {
    pixels = new Uint8ClampedArray(rowBytes * raster.height);
    const source = new Uint8Array(raster.data);
    for (let y = 0; y < raster.height; y++) pixels.set(source.subarray(y * raster.stride, y * raster.stride + rowBytes), y * rowBytes);
  }
  return new ImageData(pixels, raster.width, raster.height);
}
