import { useCallback, useEffect, useRef, useState } from 'react';
import { usePdfEngine } from './use-pdf-engine';
import { platform } from '#platform';
import type { ManagedResource, PlatformDocument } from '../platform/types';
import { LoadingStatus, VIEWER_STATUS_CLASS } from './pdf-surface';
import { PDFIUM_FONT_FALLBACK } from '../fonts/catalog';
import { beginStartupLog, completeStartupLog, failStartupLog, writeStartupInfo, writeStartupLogOnce } from './startup-log';
import { ViewerApp } from './viewer-app';
import { Welcome } from './welcome';

function useInitialDocument() {
  const [sourceDocument, setSourceDocument] = useState<PlatformDocument | null>();
  const [error, setError] = useState<Error>();
  const managedResourcesRef = useRef(new Set<ManagedResource>());

  const trackResource = useCallback((resource?: ManagedResource) => {
    if (resource) managedResourcesRef.current.add(resource);
  }, []);

  const releaseResource = useCallback((resource?: ManagedResource) => {
    if (!resource || !managedResourcesRef.current.delete(resource)) return;
    resource.release?.();
  }, []);

  useEffect(() => {
    let cancelled = false;
    writeStartupLogOnce('pdf-source', 'Loading PDF source');
    platform.loadInitialDocument().then((loaded) => {
      trackResource(loaded?.resource);
      if (cancelled) releaseResource(loaded?.resource);
      else {
        writeStartupInfo('PDF source ready', loaded ? 'PDF source attached' : 'waiting for a document');
        setSourceDocument(loaded ?? null);
      }
    }).catch((reason: unknown) => {
      if (!cancelled) {
        const nextError = reason instanceof Error ? reason : new Error(String(reason));
        failStartupLog('Unable to load PDF source', nextError.message);
        setError(nextError);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [releaseResource, trackResource]);

  useEffect(() => () => {
    for (const resource of managedResourcesRef.current) resource.release?.();
    managedResourcesRef.current.clear();
  }, []);

  return { sourceDocument, setSourceDocument, error, trackResource, releaseResource };
}

export function ViewerBootstrap({ wasmUrl }: { wasmUrl: string }) {
  const { sourceDocument, setSourceDocument, error, trackResource, releaseResource } = useInitialDocument();

  if (error) {
    return <div className={`${VIEWER_STATUS_CLASS} text-danger`}>Unable to load PDF source: {error.message}</div>;
  }

  if (sourceDocument === undefined) {
    return <LoadingStatus label="Loading PDF source…" />;
  }

  return (
    <ReadyViewer
      wasmUrl={wasmUrl}
      sourceDocument={sourceDocument}
      setSourceDocument={setSourceDocument}
      trackResource={trackResource}
      releaseResource={releaseResource}
    />
  );
}

function ReadyViewer({
  wasmUrl,
  sourceDocument,
  setSourceDocument,
  trackResource,
  releaseResource,
}: {
  wasmUrl: string;
  sourceDocument: PlatformDocument | null;
  setSourceDocument(document: PlatformDocument): void;
  trackResource(resource?: ManagedResource): void;
  releaseResource(resource?: ManagedResource): void;
}) {
  const { engine, isLoading, error } = usePdfEngine({
    wasmUrl,
    fontFallback: PDFIUM_FONT_FALLBACK,
  });

  useEffect(() => {
    if (engine && !sourceDocument) {
      completeStartupLog('Viewer ready', 'choose a PDF document');
    }
  }, [engine, sourceDocument]);

  if (!engine) {
    if (isLoading) {
      return <LoadingStatus label="Starting PDF engine…" />;
    }
    return (
      <div className={`${VIEWER_STATUS_CLASS} ${error ? 'text-danger' : ''}`}>
        {error ? `Unable to initialize PDF engine: ${error.message}` : 'PDF engine unavailable.'}
      </div>
    );
  }

  if (!sourceDocument) {
    return <Welcome onOpen={async file => {
      const document = await platform.openLocalDocument(file);
      if (!document) return;
      beginStartupLog(`PDF.ts ${__PDF_TS_BUILD_INFO__}`);
      writeStartupInfo('Local document selected', document.name ?? 'PDF document');
      trackResource(document.resource);
      setSourceDocument(document);
    }} />;
  }

  return (
    <ViewerApp
      key={sourceDocument.resource.url}
      engine={engine}
      sourceDocument={sourceDocument}
      onResourceConsumed={releaseResource}
    />
  );
}
