import type { DraftLocation, PdfFileWriter, PdfWritePlan } from '../shared/pdf-file';
import { decodeEngineResult } from './engine-wire';
import { createEventHook } from '@embedpdf/core';
import { historyPlugin } from '@embedpdf/plugin-history';
import { AbortablePromise, checkCapability, checkPluginPermission, pluginOfPermission,
  checkCollab, checkSetGroup, checkFieldAction, fieldRightsOf, collabTargetOf, permissionFlagsOf,
  type Engine, type DocumentHandle, type DocumentEvent, type DocumentSecurityService, type OpenInput, type OpenOptions,
  type PageRef } from '@embedpdf/engine-core/runtime';
import type { PdfRenderTheme } from './pdf-render-theme';
import type { PdfFontDiagnostic } from '../fonts/types';
import type { PdfRuntimeOptions } from './native-runtime';
import { PdfWorkerTransport } from './pdf-worker-transport';
import type { AdaptivePageCache } from './adaptive-page-cache';
import type { SharedDocumentSnapshot, SharedFileIdentity } from './shared-document-host';

const clients = new WeakMap<Engine, SharedDocumentClient>();
export function getSharedDocumentClient(engine: Engine) { return clients.get(engine); }
export function getRuntimeDocument(engine: Engine, id: string) { return clients.get(engine)?.getDocument(id) ?? null; }
type Security = Pick<DocumentSecurityService, 'state' | 'scope' | 'identity' | 'passwordPrompt'>;
type Path = Array<string | { page: PageRef } | { with: unknown }>;
const documentServices = new Set(['metadata', 'annotations', 'actions', 'attachments', 'forms', 'fonts', 'outline', 'search', 'render', 'pages', 'redaction', 'signatures', 'text', 'measure', 'pieceInfo', 'custom']);

function emitter<T>() {
  const listeners = new Set<(value: T) => void>();
  return {
    on(fn: (value: T) => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    emit(value: T) { for (const fn of listeners) fn(value); },
    clear() { listeners.clear(); },
  };
}

type OpenReply = { id: string; security: Security; snapshot: SharedDocumentSnapshot };
type NativeDocument = OpenReply & {
  handles: Map<string, { handle: DocumentHandle; events: ReturnType<typeof emitter<DocumentEvent>> }>;
};

/** A v3 Engine boundary. All mutation results and events come from one worker-owned document. */
export class SharedDocumentClient {
  readonly engine: Engine;
  readonly changes = emitter<SharedDocumentSnapshot>();
  private sequence = 0;
  private calls = new Map<string, { resolve(value: any): void; reject(error: unknown): void }>();
  private readonly nativeDocuments = new Map<string, NativeDocument>();
  private readonly documentsByPublicId = new Map<string, NativeDocument>();
  private readonly opening = new Set<Promise<DocumentHandle>>();
  private writers = new Map<string, PdfFileWriter>();
  private identity?: SharedFileIdentity;
  private draftLocation?: DraftLocation;
  readonly flushers = new Set<() => Promise<void>>();
  readonly ready: Promise<void>;
  constructor(private worker: PdfWorkerTransport, options: PdfRuntimeOptions = {}) {
    this.ready = new Promise((resolve, reject) => {
      worker.addEventListener('message', event => {
        const m = (event as MessageEvent).data;
        if (m.type === 'ready') resolve();
        if (m.type === 'result') {
          const call = this.calls.get(m.id); if (!call) return; this.calls.delete(m.id);
          if (m.error) call.reject(Object.assign(new Error(m.error.message), m.error)); else call.resolve(decodeEngineResult(m.result));
        }
        if (m.type === 'sharedDocument') {
          const document = this.nativeDocuments.get(m.snapshot.documentId);
          if (!document) return;
          document.snapshot = m.snapshot;
          for (const id of document.handles.keys()) this.changes.emit({ ...document.snapshot, documentId: id });
        }
        if (m.type === 'securityState' || m.type === 'documentEvent') {
          const document = this.nativeDocuments.get(m.documentId);
          if (!document) return;
          document.security = m.security;
          if (m.type === 'documentEvent') {
            for (const { events } of document.handles.values()) events.emit(m.event);
          }
        }
        if (m.type === 'writePdf') void this.write(m);
      });
      worker.addEventListener('error', event => {
        const error = new Error((event as ErrorEvent).message); reject(error);
        for (const call of this.calls.values()) call.reject(error); this.calls.clear();
      });
    });
    this.engine = {
      canOpenFiles: true,
      open: (input, openOptions) => this.open(input, openOptions),
      destroy: () => AbortablePromise.run(async () => {
        try {
          await Promise.all([...this.documentsByPublicId.keys()].map(id => this.getDocument(id)?.close()));
        } finally {
          this.worker.terminate();
          for (const call of this.calls.values()) call.reject(new Error('PDF engine disposed.'));
          this.calls.clear();
        }
      }),
    };
    clients.set(this.engine, this);
    worker.start(options);
  }
  private rpc<T>(type: string, data: object = {}): AbortablePromise<T> {
    const id = `rpc-${++this.sequence}`;
    return new AbortablePromise<T>((resolve, reject, _progress, signal) => {
      this.calls.set(id, { resolve, reject });
      let sent = false;
      signal.addEventListener('abort', () => {
        if (this.calls.delete(id) && sent) this.worker.postMessage({ type: 'abort', id });
      }, { once: true });
      void this.ready.then(() => {
        if (signal.aborted) return;
        sent = this.worker.postMessage({ ...data, type, id });
        if (!sent) throw new Error('Shared PDF worker is disconnected.');
      }).catch(error => { this.calls.delete(id); reject(error); });
    });
  }
  private open(input: OpenInput, options?: OpenOptions): AbortablePromise<DocumentHandle> {
    const id = 'id' in input ? input.id : undefined;
    const existing = id ? this.getDocument(id) : null;
    if (existing) return AbortablePromise.resolveValue(existing);
    const opening = AbortablePromise.run(async signal => {
      const reply = await this.rpc<OpenReply>('open', {
        args: [input, options, this.identity ?? `unshared:${crypto.randomUUID()}`, this.draftLocation],
      }).abortWith(signal);
      const publicId = id || reply.id;
      const attached = this.getDocument(publicId);
      if (attached) {
        if (!this.nativeDocuments.has(reply.id)) await this.rpc('close', { documentId: reply.id });
        return attached;
      }
      return this.attachDocument(reply, publicId, options?.scope ?? ['*']);
    });
    this.opening.add(opening);
    const settled = () => this.opening.delete(opening);
    void opening.then(settled, settled);
    return opening;
  }
  // Keep proxy closures out of open's scope: they must not retain its file bytes.
  private attachDocument(reply: OpenReply, publicId: string, rawScope: readonly string[]): DocumentHandle {
    let document = this.nativeDocuments.get(reply.id);
    if (document) {
      document.snapshot = reply.snapshot;
      document.security = reply.security;
    } else {
      document = { ...reply, handles: new Map() };
      this.nativeDocuments.set(reply.id, document);
    }
    const handle = this.createHandle(document, publicId, [...rawScope]);
    this.changes.emit({ ...document.snapshot, documentId: publicId });
    return handle;
  }

  private createHandle(document: NativeDocument, publicId: string, rawScope: readonly string[]): DocumentHandle {
    const events = emitter<DocumentEvent>();
    const held: number[] = [];
    const client = this;
    let closed = false;
    const rpc = <T>(type: string, data: object) => closed
      ? AbortablePromise.rejectReason<T>(new Error('PDF document handle is closed.'))
      : client.rpc<T>(type, { documentId: document.id, ...data });
    const close = () => AbortablePromise.run(async () => {
      if (closed) return;
      closed = true;
      events.clear();
      held.length = 0;
      document.handles.delete(publicId);
      client.documentsByPublicId.delete(publicId);
      // An open already sent to the worker may acquire another local handle.
      while (!document.handles.size && client.opening.size) await Promise.allSettled(client.opening);
      if (document.handles.size || client.nativeDocuments.get(document.id) !== document) return;
      client.nativeDocuments.delete(document.id);
      await client.rpc('close', { documentId: document.id });
    });
    const security = new Proxy({}, { get(_target, property: string) {
      const state = document.security;
      const flags = state.state.permissions.flags ?? permissionFlagsOf(null);
      if (property in state) return state[property as keyof Security];
      if (property === 'allows') return (permission: string) => pluginOfPermission(permission) === null
        ? checkCapability(permission as Parameters<typeof checkCapability>[0], rawScope, flags)
        : checkPluginPermission(permission, rawScope, new Set([permission]));
      if (property === 'allowsAnnotation') return (action: any, target: any = {}) => action === 'set-group'
        ? checkSetGroup('annotations', target.groupId, state.identity?.groupId, rawScope)
        : checkCollab(action, action === 'create' ? { userId: state.identity?.userId, groupId: state.identity?.groupId } : collabTargetOf(target), rawScope, state.identity ?? {}, flags);
      if (property === 'allowsField') return (action: any, target: any) => action === 'set-group'
        ? checkSetGroup('fields', target.groupId, state.identity?.groupId, rawScope)
        : checkFieldAction(action, target.groupId, rawScope, flags);
      if (property === 'fieldRights') return () => fieldRightsOf(rawScope, flags, null, state.identity?.groupId);
      return (...args: unknown[]) => rpc('call', { path: ['security'], method: property, args });
    } });
    const eventService = {
      subscribe: events.on,
      on: (type: string, fn: (event: DocumentEvent) => void) => events.on(event => { if (event.type === type) fn(event); }),
      lastServerSequence: () => null,
    };
    const build = (path: Path = []): any => new Proxy({}, { get(_target, property: string | symbol) {
      if (typeof property !== 'string' || property === 'then' || property === 'grant') return undefined;
      if (!path.length && property === 'id') return publicId;
      if (!path.length && property === 'security') return security;
      if (property === 'events') return eventService;
      if (property === 'objectNumbers') return { take: () => held.shift() ?? null, get held() { return held.length; },
        reserve: (count: number) => AbortablePromise.run(async () => {
          if (held.length < count) held.push(...await rpc<number[]>('reserve', { args: [count - held.length] }));
        }), onLost: () => () => {} };
      if (property === 'page') return (page: PageRef) => build([...path, { page }]);
      if (property === 'with') return (facts: unknown) => build([...path, { with: facts }]);
      if (property === 'ref') return (path.find(p => typeof p === 'object' && 'page' in p) as { page: PageRef } | undefined)?.page;
      if (documentServices.has(property)) return build([...path, property]);
      if (property === 'close') return close;
      return (...args: unknown[]) => {
        const task = rpc('call', { path, method: property, args });
        if (property === 'setWorkingSet') { void task.catch(() => {}); return; }
        return task;
      };
    } });
    const handle = build() as DocumentHandle;
    document.handles.set(publicId, { handle, events });
    this.documentsByPublicId.set(publicId, document);
    return handle;
  }

  private nativeId(id: string) { return this.documentsByPublicId.get(id)?.id ?? id; }
  setRenderTheme(theme: PdfRenderTheme | null) { return this.rpc<boolean>('theme', { args: [theme] }); }
  getRuntimeDiagnostics() { return this.rpc<{ active: boolean; generation: number; documents: number; idleMs: number; parsedPageBudgetBytes: number;
    parsedPageCache: ReturnType<AdaptivePageCache['stats']> | null; decodedImageBudgetBytes: number }>('runtimeDiagnostics'); }
  getFontDiagnostics() { return this.rpc<PdfFontDiagnostic[]>('fontDiagnostics'); }
  setIdentity(identity: SharedFileIdentity, location?: DraftLocation) { this.identity = identity; this.draftLocation = location; }
  getDocument(id: string) { return this.documentsByPublicId.get(id)?.handles.get(id)?.handle ?? null; }
  getSnapshot(id: string) {
    const document = this.documentsByPublicId.get(id) ?? this.nativeDocuments.get(id);
    if (document) return { ...document.snapshot, documentId: id };
  }
  getHistory(id: string) { return this.getSnapshot(id)?.history ?? { global: { canUndo: false, canRedo: false } }; }
  request(id: string, method: string, args: unknown[] = []) { return this.rpc<any>('command', { documentId: this.nativeId(id), method, args }); }
  async flush() { await Promise.all([...this.flushers].map(flush => flush())); }
  async save(id: string, writer: PdfFileWriter) {
    await this.flush(); const writerId = `writer-${++this.sequence}`; this.writers.set(writerId, writer);
    try { return await this.rpc<boolean>('save', { documentId: this.nativeId(id), args: [writerId] }); }
    finally { this.writers.delete(writerId); }
  }
  private async write(message: { id: string; writerId: string; plan: PdfWritePlan }) {
    let output;
    try {
      const writer = this.writers.get(message.writerId);
      if (!writer) throw new Error('The save destination is no longer available.');
      output = { result: await writer.writeShared(message.plan) };
    } catch (error) {
      output = { error: error instanceof Error ? error.message : String(error) };
    }
    this.worker.postMessage({ type: 'writePdfResult', id: message.id, ...output });
  }
}
export function createSharedPdfEngine(options?: PdfRuntimeOptions) {
  const client = new SharedDocumentClient(new PdfWorkerTransport(), options); return { engine: client.engine, client };
}
export function sharedHistoryPlugin() {
  const base = historyPlugin();
  return { ...base, create: ((ctx: Parameters<typeof base.create>[0]) => {
    const original = base.create(ctx); const client = getSharedDocumentClient(ctx.engine);
    if (!client) return original;
    const id = ctx.documentId!; const undone = createEventHook<any>(); const failed = createEventHook<any>();
    return { api: { ...original.api,
      undo: () => { void client.flush().then(() => client.request(id, 'undo')).catch(error => failed.emit({ error })); },
      redo: () => { void client.flush().then(() => client.request(id, 'redo')).catch(error => failed.emit({ error })); },
      canUndo: () => ctx.changes.hasPending() || client.getHistory(id).global.canUndo, canRedo: () => !ctx.changes.hasPending() && client.getHistory(id).global.canRedo,
      getUndoLabel: () => client.getHistory(id).global.canUndo ? { key: 'document.edit' } : null,
      getRedoLabel: () => client.getHistory(id).global.canRedo ? { key: 'document.edit' } : null,
      clear: () => { void client.request(id, 'clearHistory'); }, onUndone: undone.on, onUndoFailed: failed.on },
      connect: () => {
        const flush = async () => { ctx.changes.sendHolds(); await ctx.changes.whenSettled(); };
        client.flushers.add(flush); ctx.cleanup(() => { client.flushers.delete(flush); });
        ctx.listen(ctx.changes.onStaged, () => ctx.state.update(state => ({ ...state })));
        ctx.listen(client.changes.on, snapshot => { if (snapshot.documentId === id) ctx.state.update(state => ({ ...state })); });
      } };
  }) };
}
