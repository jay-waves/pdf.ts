import { sliceText, type DocumentHandle, type TextLayout, type TextRange } from '@embedpdf/engine-core/runtime';
import type { Rect } from '@embedpdf/core-geometry';

type Layout = Pick<TextLayout, 'charCount' | 'charQuad'>;

function indexCharacters(layout: Layout) {
  const boxes = [];
  let maxHeight = 0;
  for (let index = 0; index < layout.charCount; index++) {
    const quad = layout.charQuad(index);
    if (!quad) continue;
    const corners = [quad.upperLeft, quad.upperRight, quad.lowerLeft, quad.lowerRight];
    const top = Math.min(...corners.map(p => p.y)), bottom = Math.max(...corners.map(p => p.y));
    maxHeight = Math.max(maxHeight, bottom - top);
    boxes.push({ index, top, bottom, left: Math.min(...corners.map(p => p.x)), right: Math.max(...corners.map(p => p.x)) });
  }
  boxes.sort((a, b) => a.top - b.top);
  return { boxes, maxHeight };
}

function rangesIn({ boxes, maxHeight }: ReturnType<typeof indexCharacters>, rects: readonly Rect[]) {
  const hits = new Set<number>();
  for (const rect of rects) {
    let low = 0, high = boxes.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (boxes[mid].top < rect.y - maxHeight) low = mid + 1;
      else high = mid;
    }
    for (let i = low; i < boxes.length && boxes[i].top < rect.y + rect.height; i++) {
      const box = boxes[i];
      if (box.bottom > rect.y && box.right > rect.x && box.left < rect.x + rect.width) hits.add(box.index);
    }
  }
  const ranges: TextRange[] = [];
  for (const index of [...hits].sort((a, b) => a - b)) {
    const previous = ranges.at(-1);
    if (previous && previous.start + previous.count === index) previous.count++;
    else ranges.push({ start: index, count: 1 });
  }
  return ranges;
}

export function markedTextRanges(layout: Layout, rects: readonly Rect[]) {
  return rangesIn(indexCharacters(layout), rects);
}

export async function readMarkupPage(page: ReturnType<DocumentHandle['page']>, signal?: AbortSignal) {
  const text = page.text.get(), layout = page.text.layout();
  const abort = () => { text.abort(); layout.abort(); };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  try {
    const [snapshot, geometry] = await Promise.all([text, layout]);
    const index = indexCharacters(geometry);
    return (rects: readonly Rect[]) => rangesIn(index, rects).map(range => sliceText(snapshot, range)).join(' ');
  } catch (error) { abort(); throw error; }
  finally { signal?.removeEventListener('abort', abort); }
}
