import type { DraftLocation, PdfWriteResult } from '../shared/pdf-file';
import { encodeEngineResult, engineResultTransfers, ownEngineResponseBuffer } from './engine-wire';
import { createNativeRuntime, type PdfRuntimeOptions } from './native-runtime';
import type { PdfRenderTheme } from './pdf-render-theme';
import type { LocalDocumentHandle, OpenInput, OpenOptions, DocumentEvent, AbortablePromise } from '@embedpdf/engine-core/runtime';
import { SharedDocumentHost, type SharedFileIdentity } from './shared-document-host';
import { RenderTaskQueue, displayRead, documentReadPriority } from './render-task-queue';
import { readAnnotationBatches } from './annotation-read';
import type { WorkingSetPage } from '@embedpdf/engine-core/runtime';
import { SessionWorkingSets } from './session-working-sets';
import { PARSED_PAGE_BASE_BUDGET } from './adaptive-page-cache';

type Request = { type: string; id: string; visible?: boolean; documentId?: string; method?: string; args?: unknown[]; path?: Array<string | { page: unknown } | { with: unknown }>; lease?: string; options?: PdfRuntimeOptions; result?: PdfWriteResult; error?: string };
type Session = { key: string; port: MessagePort; documents: Set<string>; closed: boolean; lease: AbortController; theme: PdfRenderTheme | null;
  workingSets: SessionWorkingSets };
const sessions = new Set<Session>();
let host: SharedDocumentHost | undefined;
let native: Awaited<ReturnType<typeof createNativeRuntime>> | undefined;
let runtimeOptions: Request['options'];
let runtimeGeneration = 0;
const RUNTIME_IDLE_MS = 10_000;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
function cancelIdleRelease() { clearTimeout(idleTimer); idleTimer = undefined; }
function canReleaseRuntime() {
  return !!native && !host?.all().length && !closing.size && !writes.size && !pendingKeys.size && !active.size;
}
function scheduleIdleRelease() {
  if (idleTimer !== undefined || !canReleaseRuntime()) return;
  idleTimer = setTimeout(() => {
    idleTimer = undefined;
    void run(async () => {
      if (!canReleaseRuntime()) return;
      const previous = native!;
      // Release all roots; the connected ports can reopen a fresh runtime later.
      host = undefined; native = undefined; initializing = undefined; currentTheme = null;
      await previous.engine.destroy();
    }).catch(error => console.error('[pdf-ts] Idle runtime cleanup failed', error));
  }, RUNTIME_IDLE_MS);
}
let initializing: Promise<void> | undefined;
let currentTheme: PdfRenderTheme | null = null;
let serial = Promise.resolve();
// A message turn yields to input without the browser's nested-timer minimum delay.
const taskTurns = new MessageChannel();
let nextTurn: (() => void) | undefined;
taskTurns.port1.onmessage = () => { const next = nextTurn; nextTurn = undefined; next?.(); };
const queue = new RenderTaskQueue(next => { nextTurn = next; taskTurns.port2.postMessage(null); });
let sequence = 0;
const closing = new Map<string, Promise<void>>();
const writes = new Map<string, { session: Session; resolve(value: PdfWriteResult): void; reject(error: Error): void }>();
const cancelled = new Set<string>();
const pendingKeys = new Set<string>();
const active = new Map<string, AbortablePromise<unknown>>();
function run<T>(operation: () => Promise<T>, options?: Parameters<RenderTaskQueue['enqueue']>[1]): Promise<T> {
  const result = queue.enqueue(operation, options);
  // Closing waits for every previously submitted operation, including reordered reads.
  serial = Promise.all([serial, result.catch(() => {})]).then(() => {});
  return result;
}
function readPriority(s: Session, req: Request) {
  const read = displayRead(req);
  if (!read) {
    const priority = documentReadPriority(req);
    return priority === undefined ? undefined : () => s.workingSets.priority(priority);
  }
  return () => {
    const views = s.workingSets.get(req.documentId!);
    const sets = read.view ? [views?.get(read.view) ?? []] : [...views?.values() ?? []];
    let visibility = 0;
    for (const pages of sets) for (const page of pages) {
      if (page.page.objectNumber === read.page) visibility = Math.max(visibility,
        page.role === 'visible' ? 100 + Math.min(9, page.pixels / 1_000_000) : 40);
    }
    return s.workingSets.priority(visibility + read.detail * 10);
  };
}
function readAnnotations(s: Session, req: Request) {
  // Capture the handle inside the generator, after earlier lifecycle barriers.
  async function* steps() {
    const key = `${s.key}:${req.id}`;
    const check = () => {
      if (s.closed || cancelled.delete(key) || !s.documents.has(req.documentId!))
        throw Object.assign(new Error('PDF operation cancelled.'), { code: 'Aborted' });
    };
    check();
    const doc = host!.document(req.documentId!)!;
    const result = yield* readAnnotationBatches(doc, req.args?.[0] as Parameters<typeof doc.annotations.list>[0], async operation => {
      check();
      currentTheme = s.theme; native?.fonts?.setDiagnosticContext(s.key);
      const pending = operation();
      if ('abort' in pending) active.set(key, pending as AbortablePromise<unknown>);
      try { return await pending; } finally { active.delete(key); }
    });
    return encodeEngineResult(result);
  }
  const result = queue.enqueueSteps(steps(), { key: `${s.key}:${req.id}`, priority: () => s.workingSets.priority(-10) });
  serial = Promise.all([serial, result.catch(() => {})]).then(() => {});
  return result;
}

function clearWorkingSets(s: Session, id: string) {
  s.workingSets.delete(id);
}
function broadcast(id: string, message: object) {
  for (const s of sessions) if (!s.closed && s.documents.has(id)) s.port.postMessage(message);
}
function notify(id: string) { if (host?.document(id)) broadcast(id, { type: 'sharedDocument', snapshot: host.state(id) }); }
function security(doc: LocalDocumentHandle) {
  const protection = host?.protection(doc.id);
  const state = protection === undefined ? doc.security.state : { ...doc.security.state, encryption: { state: protection === null ? 'none' : 'encrypted', requiresPassword: false }, permissions: { ...doc.security.state.permissions, openedAs: 'owner' } };
  return { state, scope: doc.security.scope, identity: doc.security.identity, passwordPrompt: doc.security.passwordPrompt };
}
function initialize(options?: PdfRuntimeOptions) {
  return initializing ??= (async () => {
    runtimeOptions ??= options ?? {};
    native = await createNativeRuntime(runtimeOptions, () => currentTheme);
    runtimeGeneration++;
    host = new SharedDocumentHost(native.engine, { run, notify,
      protect: (bytes, sourcePassword, password) => native!.protect(bytes, sourcePassword, password),
      event: (id: string, event: DocumentEvent) => broadcast(id, { type: 'documentEvent', documentId: id, event, security: security(host!.document(id)!) }) });
  })();
}
function releaseDocument(id: string) {
  const inUse = () => {
    for (const session of sessions) if (session.documents.has(id)) return true;
    return false;
  };
  if (inUse()) return Promise.resolve();
  const existing = closing.get(id); if (existing) return existing;
  const task = serial.then(() => {
    // A queued open may attach to this document before the lane settles.
    if (!inUse()) return host!.close(id);
  }).finally(() => { closing.delete(id); scheduleIdleRelease(); });
  closing.set(id, task); return task;
}
async function closeSession(s: Session) {
  if (s.closed) return; s.closed = true; sessions.delete(s); s.lease.abort(); native?.fonts?.releaseDiagnosticContext(s.key);
  s.port.close();
  for (const key of pendingKeys) if (key.startsWith(`${s.key}:`)) {
    queue.cancel(key); active.get(key)?.abort();
  }
  for (const [id, w] of writes) if (w.session === s) { w.reject(new Error('The saving tab closed.')); writes.delete(id); }
  for (const id of s.documents) { clearWorkingSets(s, id); await releaseDocument(id); }
  s.documents.clear(); scheduleIdleRelease();
}
async function dispatch(s: Session, req: Request) {
  if (cancelled.delete(`${s.key}:${req.id}`)) throw Object.assign(new Error('PDF operation cancelled.'), { code: 'Aborted' });
  if (s.closed) throw new Error('PDF session is closed.');
  const args = req.args ?? [];
  if (req.type === 'runtimeDiagnostics') return { active: !!native, generation: runtimeGeneration, documents: host?.all().length ?? 0, idleMs: RUNTIME_IDLE_MS,
    parsedPageBudgetBytes: native?.pageCache.stats().budgetBytes ?? PARSED_PAGE_BASE_BUDGET,
    parsedPageCache: native?.pageCache.stats() ?? null, decodedImageBudgetBytes: 32 * 1024 * 1024 };
  if (req.type === 'open') await initialize();
  currentTheme = s.theme; native?.fonts?.setDiagnosticContext(s.key);
  if (req.type === 'theme') { s.theme = args[0] as PdfRenderTheme | null; return true; }
  if (req.type === 'fontDiagnostics') return native?.fonts?.getDiagnostics() ?? [];
  if (req.type === 'open') {
    native!.fonts?.resetDiagnostics();
    const [input, options, identity, location] = args as [OpenInput, OpenOptions | undefined, SharedFileIdentity, DraftLocation | undefined];
    const doc = await host!.open(identity, input, options, location);
    if (s.closed) { void releaseDocument(doc.id); throw new Error('PDF session closed while opening.'); }
    s.documents.add(doc.id);
    return { id: doc.id, security: security(doc), snapshot: host!.state(doc.id) };
  }
  const id = req.documentId!;
  if (!s.documents.has(id)) throw new Error('PDF document is not open in this session.');
  const doc = host!.document(id)!;
  if (req.type === 'close') {
    clearWorkingSets(s, id);
    s.documents.delete(id);
    await releaseDocument(id);
    return;
  }
  if (req.type === 'reserve') {
    await doc.objectNumbers.reserve(args[0] as number);
    return Array.from({ length: args[0] as number }, () => doc.objectNumbers.take());
  }
  if (req.type === 'save') return host!.save(id, plan => new Promise((resolve, reject) => {
    const writeId = `write-${++sequence}`; writes.set(writeId, { session: s, resolve, reject });
    s.port.postMessage({ type: 'writePdf', id: writeId, writerId: args[0], plan }, [plan.data]);
  }), () => { if (s.closed) throw new Error('The saving tab closed.'); });
  if (req.type === 'command') {
    if (req.method === 'undo' || req.method === 'redo') return host!.travel(id, req.method);
    if (req.method === 'setProtection') { const result = host!.setProtection(id, args[0] as string | null); broadcast(id, { type: 'securityState', documentId: id, security: security(doc) }); return result; }
    if (req.method === 'clearHistory') return host!.clearHistory(id);
    if (req.method === 'sharedDiscardDraft') return host!.discardDraft(id);
    if (req.method === 'sharedDownloadDraft') return { result: await host!.downloadDraft(id) };
    return host!.state(id);
  }
  // Only document-owned public service paths cross this boundary. No SDK internals.
  let target: any = doc;
  for (const segment of req.path ?? []) {
    if (typeof segment === 'string') {
      if (['__proto__', 'constructor', 'prototype'].includes(segment)) throw new Error('Invalid document method.');
      target = target[segment];
    } else if ('page' in segment) target = target.page(segment.page);
    else {
      const facts = segment.with as { view?: string };
      target = target.with(typeof facts?.view === 'string' ? { ...facts, view: `${s.key}:${facts.view}` } : facts);
    }
  }
  if (['__proto__', 'constructor', 'prototype'].includes(req.method!) || typeof target?.[req.method!] !== 'function') throw new Error('Unknown document operation.');
  await host!.prepareCall(id, req);
  const pending = target[req.method!](...args);
  if (pending?.abort) active.set(`${s.key}:${req.id}`, pending);
  try {
    const result = await pending;
    if (req.method === 'unlock' && req.path?.[0] === 'security') {
      host!.unlocked(id, (args[0] as { password: string }).password);
      broadcast(id, { type: 'securityState', documentId: id, security: security(doc) });
    }
    // Local render.raw() returns a fresh standalone raster; only this owned
    // allocation may be detached. Other SDK result buffers remain borrowed.
    if (req.method === 'raw' && req.path?.at(-1) === 'render' && result?.data instanceof ArrayBuffer) ownEngineResponseBuffer(result.data);
    return encodeEngineResult(result);
  } finally { active.delete(`${s.key}:${req.id}`); }
}
function connect(port: MessagePort) {
  const key = crypto.randomUUID();
  const workingSets = new SessionWorkingSets((id, view, pages) => host?.document(id)?.setWorkingSet(`${key}:${view}`, pages));
  const s: Session = { key, port, documents: new Set(), closed: false, lease: new AbortController(), theme: null, workingSets }; sessions.add(s);
  port.onmessage = (event: MessageEvent<Request>) => {
    const req = event.data;
    if (req.type === 'visibility') {
      if (!s.closed && typeof req.visible === 'boolean') s.workingSets.setVisible(req.visible);
      return;
    }
    if (req.type === 'init') {
      const lease = req.lease;
      if (!lease) { port.postMessage({ type: 'error', error: 'Missing PDF session lease.' }); return; }
      cancelIdleRelease();
      void run(() => initialize(req.options)).then(() => {
        if (!s.closed) port.postMessage({ type: 'ready' });
        scheduleIdleRelease();
      }, error => { if (!s.closed) port.postMessage({ type: 'error', error: String(error) }); });
      void navigator.locks.request(lease, { signal: s.lease.signal }, () => closeSession(s)).catch(error => {
        if (!s.closed) {
          port.postMessage({ type: 'error', error: String(error) });
          void closeSession(s);
        }
      });
      return;
    }
    if (req.type === 'disconnect') { void closeSession(s); return; }
    if (req.type === 'abort') {
      const key = `${s.key}:${req.id}`; const task = active.get(key);
      if (task) task.abort(); else if (!queue.cancel(key) && pendingKeys.has(key)) cancelled.add(key); return;
    }
    if (req.type === 'writePdfResult') {
      const w = writes.get(req.id); if (!w || w.session !== s) return; writes.delete(req.id);
      if (req.error) w.reject(new Error(req.error)); else w.resolve(req.result!); return;
    }
    // These are scheduling hints, not native operations. Keep both schedulers up to
    // date even while an old render is yielding; never queue intermediate viewports.
    if (req.type === 'call' && req.method === 'setWorkingSet' && !req.path?.length) {
      const id = req.documentId!;
      if (s.closed || !s.documents.has(id)) {
        if (!s.closed) port.postMessage({ type: 'result', id: req.id, error: { message: 'PDF document is not open in this session.' } });
        return;
      }
      const [view, pages] = req.args as [string, readonly WorkingSetPage[]];
      s.workingSets.set(id, view, pages);
      port.postMessage({ type: 'result', id: req.id });
      return;
    }
    if (req.type !== 'runtimeDiagnostics') cancelIdleRelease();
    pendingKeys.add(`${s.key}:${req.id}`);
    // Saves wait on the disk lane outside the native operation lane, so other tabs can edit.
    const task = req.type === 'save' || req.type === 'close' ? dispatch(s, req)
      : req.type === 'open' ? Promise.all([...closing.values()]).then(() => run(() => dispatch(s, req)))
      : documentReadPriority(req) === -10 ? readAnnotations(s, req)
      : run(() => dispatch(s, req), { key: `${s.key}:${req.id}`, priority: readPriority(s, req) });
    void task.then(result => { if (!s.closed) port.postMessage({ type: 'result', id: req.id, result }, engineResultTransfers(result)); }).catch(error => {
      if (!s.closed) port.postMessage({ type: 'result', id: req.id, error: { message: error?.message ?? String(error), code: error?.code, details: error?.details } });
    }).finally(() => { const key = `${s.key}:${req.id}`; pendingKeys.delete(key); cancelled.delete(key); scheduleIdleRelease(); });
  };
}
(self as unknown as SharedWorkerGlobalScope).onconnect = event => connect(event.ports[0]);
interface SharedWorkerGlobalScope { onconnect: (event: MessageEvent) => void }
