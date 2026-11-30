import { useEffect, useState, useSyncExternalStore } from 'react';
import { annotationKey, type Kernel } from '@embedpdf/core';
import type { Annotation } from '@embedpdf/plugin-annotation';
import { SelectionToken, type SelectionCapability } from '@embedpdf/plugin-selection';
import { StageToken, type StageCapability } from '@embedpdf/plugin-stage';
import { AnnotationMenu, addNearbyNote, type NearbyNoteTarget } from '../annotations/annotation-menu';
import { getAnnotationCapability } from '../annotations/annotations';
import { SelectionMenu } from '../selection/selection-menu';
import { isEditableTarget, normalizePdfText } from '../shared/utils';
import type { ViewerCommandDispatch } from './viewer-controller';

type Point = { x: number; y: number };

type MenuTarget = { registry: Kernel; documentId: string; pointer: Point } & (
  | { kind: 'selection'; text?: string }
  | { kind: 'annotation'; selected: readonly Annotation[] }
);

const TEXT_SELECTION_HIT_PADDING = 6;

function isTextSelectionHit(stage: StageCapability, selection: SelectionCapability, { x, y }: Point) {
  return selection.getSnapshot().pages.some(({ page, segments }) => segments.some(({ rect }) => {
    const corners = [
      { x: rect.x, y: rect.y }, { x: rect.x + rect.width, y: rect.y },
      { x: rect.x, y: rect.y + rect.height }, { x: rect.x + rect.width, y: rect.y + rect.height },
    ].map(point => stage.pageToViewport(page, point));
    if (corners.some(point => !point)) return false;
    const points = corners.filter(point => point !== null);
    return x >= Math.min(...points.map(point => point.x)) - TEXT_SELECTION_HIT_PADDING
      && x <= Math.max(...points.map(point => point.x)) + TEXT_SELECTION_HIT_PADDING
      && y >= Math.min(...points.map(point => point.y)) - TEXT_SELECTION_HIT_PADDING
      && y <= Math.max(...points.map(point => point.y)) + TEXT_SELECTION_HIT_PADDING;
  }));
}

function isViewerEvent(event: MouseEvent) {
  const path = event.composedPath();
  return path.some(target => target instanceof HTMLElement && target.classList.contains('viewer'))
    && !path.some(isEditableTarget);
}

export function ContextMenu({ registry, documentId, container, dispatch }: {
  registry?: Kernel;
  documentId?: string | null;
  container: HTMLElement | null;
  dispatch: ViewerCommandDispatch;
}) {
  const [target, setTarget] = useState<MenuTarget | null>(null);
  const menu = target?.registry === registry && target?.documentId === documentId ? target : null;
  const pointer = menu?.pointer;
  const documentStatus = useSyncExternalStore(
    listener => registry?.subscribe(listener) ?? (() => {}),
    () => documentId ? registry?.documents.get(documentId)?.status ?? null : null,
  );
  const selection = registry?.tryCapability(SelectionToken, documentId ?? undefined);
  const annotation = getAnnotationCapability(registry, documentId);
  const stage = registry?.tryCapability(StageToken, documentId ?? undefined);

  useEffect(() => {
    if (!registry || !documentId || !container) return;
    const input = new AbortController();
    const { signal } = input;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey
        || event.composedPath().some(isEditableTarget)
        || isEditableTarget(document.activeElement)
        || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
        if (window.getSelection()?.toString() || !selection?.hasSelection()) return;
        event.preventDefault();
        event.stopPropagation();
        void selection.readText().then(value => {
          const text = normalizePdfText(value);
          if (text) return navigator.clipboard.writeText(text);
        }).catch(error => console.error('[pdf-ts] failed to copy selected text', error));
      } else if (!event.ctrlKey && !event.metaKey && (event.key === 'Delete' || event.key === 'Backspace')) {
        if (!annotation?.selection.getSelected().some(item => annotation.canDelete(item.ref))) return;
        event.preventDefault();
        event.stopPropagation();
        void annotation.selection.delete();
      } else return;

      setTarget(null);
    };

    const toViewport = (event: MouseEvent) => {
      const viewport = container.querySelector<HTMLElement>('.viewer');
      if (!viewport) return;
      const bounds = viewport.getBoundingClientRect();
      return {
        x: event.clientX - bounds.left - viewport.clientLeft,
        y: event.clientY - bounds.top - viewport.clientTop,
      };
    };
    const annotationAt = (point: Point | undefined) => {
      const page = point && stage?.getPageAt(point);
      return page ? annotation?.getAt(page.ref, page.point) : null;
    };
    const showAnnotationMenu = (event: MouseEvent, selected: readonly Annotation[]) => {
      setTarget({ kind: 'annotation', registry, documentId, selected, pointer: { x: event.clientX, y: event.clientY } });
    };

    const onClick = (event: MouseEvent) => {
      if (event.button !== 0) return;
      const element = event.target instanceof Element ? event.target : null;
      const badge = element?.closest<HTMLElement>('[data-annotation-comment-id]');
      if (badge?.dataset.annotationCommentId) {
        dispatch({ type: 'ui/open-overlay', overlay: {
          type: 'comment-editor', annotationId: badge.dataset.annotationCommentId, pointerX: event.clientX,
        } });
        setTarget(null);
        return;
      }
      if (!isViewerEvent(event) || !annotation) return;
      const hit = annotationAt(toViewport(event));
      const selected = annotation.selection.getSelected();
      // Annotation paint is pointer-transparent. Check that the click selected the model hit.
      if (!hit || !selected.some(item => annotationKey(item.ref) === annotationKey(hit.ref))) return;
      if (selected.length === 1 && selected[0].subtype === 'text') {
        dispatch({ type: 'ui/open-overlay', overlay: {
          type: 'comment-editor', annotationId: annotationKey(selected[0].ref), pointerX: event.clientX,
        } });
        setTarget(null);
      } else showAnnotationMenu(event, selected);
    };

    const onContextMenu = (event: MouseEvent) => {
      if (!isViewerEvent(event)) return;
      event.preventDefault();
      event.stopPropagation();

      const point = toViewport(event);
      if (stage && point && selection?.hasSelection() && isTextSelectionHit(stage, selection, point)) {
        const opened: MenuTarget = {
          kind: 'selection', registry, documentId, pointer: { x: event.clientX, y: event.clientY },
        };
        setTarget(opened);
        void selection.readText().then(value => {
          if (signal.aborted) return;
          const text = normalizePdfText(value);
          setTarget(current => current === opened ? { ...opened, text } : current);
        }).catch(error => console.error('[pdf-ts] failed to read selection', error));
        return;
      }

      const hit = annotationAt(point);
      if (!hit || !annotation) {
        setTarget(null);
        return;
      }
      const selected = annotation.selection.getSelected();
      if (selected.some(item => annotationKey(item.ref) === annotationKey(hit.ref))) {
        showAnnotationMenu(event, selected);
      } else {
        annotation.selection.select([hit.ref]);
        showAnnotationMenu(event, annotation.selection.getSelected());
      }
    };

    window.addEventListener('keydown', onKeyDown, { capture: true, signal });
    container.addEventListener('click', onClick, { signal });
    container.addEventListener('contextmenu', onContextMenu, { capture: true, signal });
    return () => input.abort();
  }, [container, documentId, registry, dispatch, documentStatus, annotation, selection, stage]);

  useEffect(() => {
    if (!pointer) return;
    const close = () => setTarget(current => current?.pointer === pointer ? null : current);
    window.addEventListener('resize', close);
    const unsubscribeCamera = stage?.onCameraChanged(close);
    const unsubscribeSelection = annotation?.onSelectionChanged(() => {
      setTarget(current => current?.kind === 'annotation' && current.pointer === pointer ? null : current);
    });
    return () => {
      window.removeEventListener('resize', close);
      unsubscribeCamera?.();
      unsubscribeSelection?.();
    };
  }, [pointer, stage, annotation]);

  if (!menu || !registry || !documentId) return null;

  const close = () => setTarget(current => current?.pointer === menu.pointer ? null : current);
  const editNote = (annotationId: string) => {
    dispatch({ type: 'ui/open-overlay', overlay: {
      type: 'comment-editor', annotationId, pointerX: menu.pointer.x,
    } });
    close();
  };
  const createNote = async (target: NearbyNoteTarget) => {
    if (!annotation) return;
    const viewport = container?.querySelector<HTMLElement>('.viewer') ?? null;
    const annotationId = await addNearbyNote(registry, documentId, annotation, target, viewport, menu.pointer.x);
    editNote(annotationId);
  };

  if (menu.kind === 'selection') return selection && <SelectionMenu
    pointer={menu.pointer}
    text={menu.text}
    selection={selection}
    annotation={annotation}
    onClose={close}
    onAddNote={createNote}
    onTranslate={request => dispatch({ type: 'ui/open-overlay', overlay: { type: 'translation', request } })}
  />;

  return annotation && <AnnotationMenu
    registry={registry}
    documentId={documentId}
    annotation={annotation}
    selected={menu.selected}
    pointer={menu.pointer}
    onClose={close}
    onEditNote={editNote}
    onAddNote={createNote}
    onOpenColors={() => {
      dispatch({ type: 'ui/open-overlay', overlay: { type: 'side-panel', panel: 'colors' } });
      close();
    }}
  />;
}
