import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { Kernel } from '@embedpdf/core';
import type { ExternalDocumentChange, ManagedResource, PlatformDocument } from '../platform/types';
import { ViewerStage } from './viewer-stage';
import { waitForDocumentPaint } from './document-paint';

export type PendingDocument = { documentId: string; stage: ViewerStage; presentationPage: number | null };
type ReloadPhase =
  | { type: 'working' }
  | { type: 'unlock'; documentId: string }
  | { type: 'paint'; document: PendingDocument };

const WORKING: ReloadPhase = { type: 'working' };

/** Stage external updates offscreen; the active view owns the old document until commit. */
export function useDocumentReplacement({
  registry, stage, documentId, sourceDocument, resolvedDocumentName,
  viewerRootRef, hasUnsavedChanges, activateDocument, onResourceConsumed, closeOverlay,
}: {
  registry?: Kernel;
  stage: ViewerStage | null;
  documentId: string | null;
  sourceDocument?: PlatformDocument;
  resolvedDocumentName?: string;
  viewerRootRef: RefObject<HTMLElement | null>;
  hasUnsavedChanges(): boolean;
  activateDocument(registry: Kernel, stage: ViewerStage, cleanup?: () => void): void;
  onResourceConsumed(resource?: ManagedResource): void;
  closeOverlay(): void;
}) {
  const [currentResource, setCurrentResource] = useState(sourceDocument?.resource);
  const [phase, setPhase] = useState<ReloadPhase | null>(null);
  const reloadAbortRef = useRef<AbortController | null>(null);
  const queuedChangeRef = useRef<ExternalDocumentChange | null>(null);
  const [reloadFailure, setReloadFailure] = useState<{ change: ExternalDocumentChange; message: string } | null>(null);
  const [externalChange, setExternalChange] = useState<ExternalDocumentChange | null>(null);
  useEffect(() => () => { reloadAbortRef.current?.abort(); }, []);

  const reloadExternalDocument = useCallback(async (change: ExternalDocumentChange) => {
    if (!registry || !stage || !documentId) return;
    if (reloadAbortRef.current) { queuedChangeRef.current = change; return; }
    const manager = registry.documents;
    if (!manager.has(documentId)) return;

    const discardConfirmed = hasUnsavedChanges();
    const replacementId = crypto.randomUUID();
    const controller = new AbortController();
    const { signal } = controller;
    reloadAbortRef.current = controller;
    setPhase(WORKING);
    let stagedCleanup: (() => void) | undefined;
    let committed = false;
    setReloadFailure(null);
    try {
      // EmbedPDF owns loading, IDs, document state and native handle lifetime.
      // Keep the old document active until the replacement has actually painted.
      const opened = await manager.open({ kind: 'url', url: change.resource.url, id: replacementId }, {
        name: resolvedDocumentName ?? 'document.pdf', activate: false, signal,
      });
      if (opened.document.status === 'locked') {
        await new Promise<void>((resolve, reject) => {
          const cleanup = () => { unsubscribe(); signal.removeEventListener('abort', abort); };
          const abort = () => { cleanup(); reject(new DOMException('Reload cancelled.', 'AbortError')); };
          const unsubscribe = manager.onOpened((event) => {
            if (event.documentId === replacementId) { cleanup(); resolve(); }
          });
          signal.addEventListener('abort', abort, { once: true });
          if (signal.aborted) abort();
          else setPhase({ type: 'unlock', documentId: replacementId });
        });
      }
      signal.throwIfAborted();
      if (!discardConfirmed && hasUnsavedChanges()) {
        setExternalChange(change);
        return;
      }
      const snapshot = stage.captureView();
      const nextStage = new ViewerStage(registry, replacementId);
      stagedCleanup = nextStage.install();
      const nextPage = Math.min(snapshot.pageNumber, manager.get(replacementId)!.pageCount);
      const document: PendingDocument = {
        documentId: replacementId, stage: nextStage,
        presentationPage: snapshot.mode === 'presentation' ? nextPage : null,
      };
      flushSync(() => setPhase({ type: 'paint', document }));
      await nextStage.restoreView(snapshot, signal);
      await waitForDocumentPaint(viewerRootRef.current!, replacementId, signal);
      signal.throwIfAborted();
      if (!discardConfirmed && hasUnsavedChanges()) {
        setExternalChange(change);
        return;
      }
      flushSync(() => {
        manager.setActive(replacementId);
        activateDocument(registry, nextStage, stagedCleanup);
        setPhase(WORKING);
        setCurrentResource(change.resource);
        setExternalChange(null);
      });
      committed = true; // Active session now owns the document and its cleanup.
      change.accept();
      onResourceConsumed(change.resource);
      await manager.close(documentId);
    } finally {
      try {
        if (!committed) {
          setPhase(WORKING);
          stagedCleanup?.();
          if (manager.has(replacementId)) await manager.close(replacementId);
        }
      } finally {
        reloadAbortRef.current = null;
        setPhase(null);
      }
    }
  }, [activateDocument, documentId, hasUnsavedChanges, onResourceConsumed, registry, resolvedDocumentName, stage]);

  const handleExternalChange = useCallback((change: ExternalDocumentChange) => {
    if (reloadAbortRef.current) { queuedChangeRef.current = change; return; }
    if (hasUnsavedChanges()) {
      closeOverlay();
      setExternalChange(change);
      return;
    }
    void reloadExternalDocument(change).catch((error) => {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.error('[pdf-ts] failed to reload externally updated PDF', error);
      setReloadFailure({ change, message: 'Could not load the updated PDF. The current version is still open.' });
    });
  }, [closeOverlay, hasUnsavedChanges, reloadExternalDocument]);

  useEffect(() => sourceDocument?.watchForChanges?.(handleExternalChange), [handleExternalChange, sourceDocument]);
  useEffect(() => {
    if (phase || reloadAbortRef.current || !queuedChangeRef.current) return;
    const change = queuedChangeRef.current;
    queuedChangeRef.current = null;
    handleExternalChange(change);
  }, [handleExternalChange, phase]);

  return {
    currentResource,
    pendingDocument: phase?.type === 'paint' ? phase.document : null,
    reloadPasswordId: phase?.type === 'unlock' ? phase.documentId : null,
    reloadFailure, externalChange,
    reloadExternalDocument, handleExternalChange,
    cancelReload: () => reloadAbortRef.current?.abort(),
  };
}
