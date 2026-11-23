import type { DraftState } from '../engine/persistence/document-draft';
import type { SharedDocumentSnapshot } from '../engine/shared-document-host';
import { getSharedDocumentClient } from '../engine/shared-document-client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Engine, Kernel } from '@embedpdf/core';
import { createDocumentOutput } from './pdf-save';
import type { PdfFileHandle } from '../platform/types';

function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError';
}

const CLEAN_DRAFT: DraftState = { draftStatus: 'clean', draftRevision: 0 };

export function useDocumentPersistence({
  engine,
  registry,
  documentId,
  fileHandle,
  title,
}: {
  engine: Engine;
  registry: Kernel | undefined;
  documentId: string | null;
  fileHandle?: PdfFileHandle;
  title: string;
}) {
  const output = useMemo(() => createDocumentOutput({ engine, registry, documentId, fileHandle }),
    [engine, registry, documentId, fileHandle]);
  const saveInProgressRef = useRef<Promise<boolean> | null>(null);
  const shared = getSharedDocumentClient(engine);
  const [snapshot, setSnapshot] = useState<SharedDocumentSnapshot>();
  const current = snapshot?.documentId === documentId ? snapshot : undefined;
  const isDirty = !!current && current.revision !== current.savedRevision;
  const draft = current ?? CLEAN_DRAFT;
  const hasUnsavedChanges = useCallback(() => {
    const live = documentId ? shared?.getSnapshot(documentId) : undefined;
    return !!live && live.revision !== live.savedRevision;
  }, [documentId, shared]);

  useEffect(() => {
    document.title = `${isDirty ? '*' : ''}${title}`;
  }, [isDirty, title]);

  useEffect(() => {
    if (!documentId || !shared) return;
    const sync = (snapshot: SharedDocumentSnapshot) => {
      if (snapshot.documentId !== documentId) return;
      fileHandle?.observeSharedSave?.(snapshot);
      setSnapshot(snapshot);
    };
    const latest = shared.getSnapshot(documentId);
    if (latest) sync(latest);
    const unsubscribe = shared.changes.on(sync);
    return () => { unsubscribe(); fileHandle?.observeSharedSave?.(undefined); };
  }, [documentId, shared, fileHandle]);

  const saveDocument = useCallback(
    (): Promise<boolean> => {
      if (!hasUnsavedChanges()) return Promise.resolve(true);
      if (saveInProgressRef.current) return saveInProgressRef.current;

      const save = output.save()
        .catch((error) => {
          if (!isAbortError(error)) {
            console.error('[pdf-ts] failed to save PDF', error);
          }
          return false;
        })
        .finally(() => {
          saveInProgressRef.current = null;
        });
      saveInProgressRef.current = save;
      return save;
    },
    [output, hasUnsavedChanges],
  );

  useEffect(() => {
    if (!isDirty || draft.draftStatus === 'saved') return;
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty, draft.draftStatus]);

  return { isDirty, draft, saveDocument, exportDocument: output.export, saveCopy: output.saveCopy, hasUnsavedChanges };
}

function handleBeforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = '';
}
