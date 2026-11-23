import { rasterImageData } from '../shared/pdf-raster';
import type { PageRenderRaster } from '@embedpdf/engine-core/runtime';

/** Raw RGBA -> canvas: no image file, Blob, object URL or decoder. */
export function paintRaster(canvas: HTMLCanvasElement, raster: Pick<PageRenderRaster, 'data' | 'width' | 'height' | 'stride'>) {
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D is unavailable.');
  if (canvas.width !== raster.width) canvas.width = raster.width;
  if (canvas.height !== raster.height) canvas.height = raster.height;
  context.putImageData(rasterImageData(raster), 0, 0);
  canvas.dataset.painted = 'true';
  canvas.dataset.paintVersion = String(Number(canvas.dataset.paintVersion ?? 0) + 1);
}

/** Keep retention until a presentation opportunity; cancel the report on unmount. */
export function afterCanvasPaint(callback: () => void) {
  let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(callback); });
  return () => cancelAnimationFrame(frame);
}
export function releaseCanvas(canvas: HTMLCanvasElement) {
  canvas.width = canvas.height = 0;
  delete canvas.dataset.painted;
}
