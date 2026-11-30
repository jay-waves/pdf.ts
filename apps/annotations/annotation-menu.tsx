import { annotationKey, type Kernel } from '@embedpdf/core';
import type { Annotation, AnnotationCapability } from '@embedpdf/plugin-annotation';
import { RenderToken } from '@embedpdf/plugin-render';
import { StageToken } from '@embedpdf/plugin-stage';
import { Copy, Image as ImageIcon, Link, MessageSquareMore, PaintBucket, Trash2 } from 'lucide-react';
import { platform } from '#platform';
import { ContextMenuButton, ContextMenuToolbar } from '../components/context-menu-toolbar';
import { getDocument } from '../document/viewer-document';
import { getExternalUrl } from '../shared/url';
import { normalizePdfText } from '../shared/utils';
import { createCommentAnnotation, getAnnotationRects, isCaptureAnnotation, isTextMarkupAnnotation, type CaptureAnnotation } from './annotations';
import { readMarkupPage } from './markup-text';

const CAPTURE_PADDING = 3;
const CAPTURE_SCALE = 4;
const MAX_CAPTURE_PIXELS = 16_000_000;

async function copyAnnotationImage(registry: Kernel, documentId: string, annotation: CaptureAnnotation) {
  const render = registry.tryCapability(RenderToken, documentId);
  const page = registry.documents.getPage(annotation.page, documentId);
  if (!render || !page) throw new Error('Image clipboard is unavailable');
  const rects = getAnnotationRects(annotation);
  const x = Math.max(0, Math.min(...rects.map((rect) => rect.x)) - CAPTURE_PADDING);
  const y = Math.max(0, Math.min(...rects.map((rect) => rect.y)) - CAPTURE_PADDING);
  const right = Math.min(page.size.width, Math.max(...rects.map((rect) => rect.x + rect.width)) + CAPTURE_PADDING);
  const bottom = Math.min(page.size.height, Math.max(...rects.map((rect) => rect.y + rect.height)) + CAPTURE_PADDING);
  const rect = { x, y, width: right - x, height: bottom - y };
  if (rect.width <= 0 || rect.height <= 0) throw new Error('Annotation has no visible area');
  const image = render.renderPage(annotation.page, { rect,
    scale: Math.min(CAPTURE_SCALE, Math.sqrt(MAX_CAPTURE_PIXELS / (rect.width * rect.height))),
    rotation: registry.tryCapability(StageToken, documentId)?.getViewRotation() ?? 0,
    format: 'png', includeAnnotations: false, includeFormFields: true,
  }).then((image) => image.blob());
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': image })]);
}

export function AnnotationMenu({ registry, documentId, annotation, selected, pointer, onClose, onEditNote, onAddNote, onOpenColors }: {
  registry: Kernel;
  documentId: string;
  annotation: AnnotationCapability;
  selected: readonly Annotation[];
  pointer: { x: number; y: number };
  onClose(): void;
  onEditNote(id: string): void;
  onAddNote(target: NearbyNoteTarget): Promise<void>;
  onOpenColors(): void;
}) {
  const target = selected[0];
  if (!target) return null;
  const single = selected.length === 1 ? target : undefined;
  const link = single?.subtype === 'link' && single.target?.kind === 'uri'
    ? getExternalUrl(single.target.uri)
    : null;

  const copyMarkup = async () => {
    const document = getDocument(registry, documentId);
    if (!document || !isTextMarkupAnnotation(single)) return;
    const readText = await readMarkupPage(document.page(single.page));
    const text = normalizePdfText(readText(getAnnotationRects(single)));
    if (text) await navigator.clipboard.writeText(text);
  };

  return <ContextMenuToolbar pointer={pointer} label="Annotation actions" align="start" onClose={onClose}>
    {isTextMarkupAnnotation(single) && <ContextMenuButton label="Copy" icon={Copy} onClick={() => {
      onClose();
      void copyMarkup().catch(error => console.error('[pdf-ts] failed to copy text markup', error));
    }} />}
    {isCaptureAnnotation(single) && <ContextMenuButton label="Copy image" icon={ImageIcon} onClick={() => {
      onClose();
      void copyAnnotationImage(registry, documentId, single).catch(error => console.error('[pdf-ts] failed to copy annotation image', error));
    }} />}
    {link && <ContextMenuButton label="Open link" icon={Link} onClick={() => {
      platform.openExternal(link);
      onClose();
    }} />}
    {target.subtype !== 'text' && target.contents?.trim() && (
      <ContextMenuButton label="Edit existing comment" icon={MessageSquareMore}
        onClick={() => onEditNote(annotationKey(target.ref))} />
    )}
    <ContextMenuButton label={target.subtype === 'text' ? 'Edit comment' : 'Add nearby note'} icon={MessageSquareMore}
      onClick={() => {
        if (target.subtype === 'text') onEditNote(annotationKey(target.ref));
        else {
          onClose();
          void onAddNote(target).catch(error => console.error('[pdf-ts] failed to add nearby note', error));
        }
      }}
    />
    <ContextMenuButton label="Colors" icon={PaintBucket} onClick={onOpenColors} />
    <ContextMenuButton label="Delete" icon={Trash2} onClick={() => {
      void annotation.selection.delete();
      onClose();
    }} />
  </ContextMenuToolbar>;
}

export type NearbyNoteTarget = Pick<Annotation, 'page' | 'rect'>;

export function addNearbyNote(
  registry: Kernel,
  documentId: string,
  annotation: AnnotationCapability,
  target: NearbyNoteTarget,
  viewport: HTMLElement | null,
  pointerX: number,
) {
  const stage = registry.tryCapability(StageToken, documentId);
  const page = registry.documents.getPage(target.page, documentId);
  const { page: ref, rect } = target;
  const pageBox = page && stage?.pageRectToViewport(ref, { x: 0, y: 0, ...page.size });
  const targetBox = stage?.pageRectToViewport(ref, rect);
  if (!viewport || !stage || !page || !pageBox || !targetBox) return createCommentAnnotation(annotation, target);

  const size = Math.min(24, page.size.width, page.size.height);
  const rotated = (stage.getPageBox(ref)?.rotation ?? 0) % 180 !== 0;
  const screenSize = size * pageBox.width / (rotated ? page.size.height : page.size.width);
  const below = targetBox.y + targetBox.height + 4;
  const above = targetBox.y - screenSize - 4;
  const fitsBelow = below + screenSize <= Math.min(pageBox.y + pageBox.height, viewport.clientHeight);
  const viewportX = pointerX - viewport.getBoundingClientRect().left - viewport.clientLeft;
  const x = Math.max(pageBox.x, Math.min(pageBox.x + pageBox.width - screenSize, viewportX));
  const y = Math.max(pageBox.y, Math.min(pageBox.y + pageBox.height - screenSize, fitsBelow || above < pageBox.y ? below : above));
  const first = stage.viewportToPage(ref, { x, y });
  const last = stage.viewportToPage(ref, { x: x + screenSize, y: y + screenSize });
  const noteRect = first && last ? {
    x: Math.max(0, Math.min(page.size.width - size, first.x, last.x)),
    y: Math.max(0, Math.min(page.size.height - size, first.y, last.y)),
    width: size,
    height: size,
  } : undefined;
  return createCommentAnnotation(annotation, target, noteRect);
}
