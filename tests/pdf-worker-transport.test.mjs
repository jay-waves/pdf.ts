import assert from 'node:assert/strict';
import test from 'node:test';
import { PdfWorkerTransport } from '../apps/engine/pdf-worker-transport.ts';

function setup(t, shared = true) {
  const endpoints = [];
  let lease;
  class Port extends EventTarget {
    messages = [];
    postMessage(message) { this.messages.push(message); }
    start() {}
    close() { this.closed = true; }
  }
  class Worker extends EventTarget {
    port = new Port();
    constructor() { super(); endpoints.push(this); }
  }
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: 'hidden' });
  class ErrorEvent extends Event {
    constructor(type, { message }) { super(type); this.message = message; }
  }
  const globals = { window, document, ErrorEvent, SharedWorker: shared ? Worker : undefined,
    navigator: { locks: { request: (_name, _options, callback) => (lease = Promise.resolve().then(callback)) } } };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  const transport = new PdfWorkerTransport();
  const errors = [];
  transport.addEventListener('error', event => errors.push(event.message));
  transport.start({});
  return { transport, window, document, endpoints, errors, lease };
}

test('the shared session starts hidden, follows visibility and BFCache, then releases its lock', async t => {
  const { transport, window, document, endpoints, lease } = setup(t);
  await Promise.resolve();
  const [{ port }] = endpoints;
  assert.deepEqual(port.messages[0], { type: 'visibility', visible: false });
  assert.equal(port.messages[1].type, 'init');
  assert.match(port.messages[1].lease, /^pdf-ts-session:/);
  port.dispatchEvent(new MessageEvent('message', { data: { type: 'ready' } }));
  document.visibilityState = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  assert.deepEqual(port.messages.at(-1), { type: 'visibility', visible: true });
  window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }));
  assert.deepEqual(port.messages.at(-1), { type: 'visibility', visible: false });
  assert.equal(port.closed, undefined);
  window.dispatchEvent(new Event('pageshow'));
  assert.deepEqual(port.messages.at(-1), { type: 'visibility', visible: true });
  window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }));
  transport.terminate();
  await lease;
  assert.equal(port.closed, true);
  assert.deepEqual(port.messages.at(-1), { type: 'disconnect' });
  const count = port.messages.length;
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('pageshow'));
  assert.equal(port.messages.length, count);
});

test('a shared worker startup error closes the port and releases the lock', async t => {
  const { transport, endpoints, errors, lease } = setup(t);
  await Promise.resolve();
  const [{ port }] = endpoints;
  port.dispatchEvent(new MessageEvent('message', { data: { type: 'error', error: 'startup failed' } }));
  await lease;
  assert.deepEqual(errors, ['startup failed']);
  assert.equal(port.closed, true);
  assert.equal(transport.postMessage({ type: 'call' }), false);
});

test('missing SharedWorker surfaces the browser requirement', async t => {
  const { endpoints, errors } = setup(t, false);
  await Promise.resolve();
  assert.equal(endpoints.length, 0);
  assert.match(errors[0], /requires SharedWorker and Web Locks/);
});
