/** Connects one viewer session to the shared PDF engine. */
export class PdfWorkerTransport extends EventTarget {
  private worker?: SharedWorker;
  private readonly leaseAbort = new AbortController();
  private releaseLease?: () => void;
  private startupTimer?: ReturnType<typeof setTimeout>;

  start(options: object) {
    window.addEventListener('pagehide', this.onPageHide);
    window.addEventListener('pageshow', this.onVisibility);
    document.addEventListener('visibilitychange', this.onVisibility);
    void this.connect(options).catch(error => this.fail(error instanceof Error ? error.message : String(error)));
  }

  private async connect(options: object) {
    if (typeof SharedWorker === 'undefined' || !navigator.locks) {
      throw new Error('PDF viewing requires SharedWorker and Web Locks in a secure browser context.');
    }
    this.startupTimer = setTimeout(() => this.fail('The shared PDF worker did not start within 30 seconds.'), 30_000);
    // The browser releases the lock when a tab closes, crashes or is discarded.
    const lease = `pdf-ts-session:${crypto.randomUUID()}`;
    await navigator.locks.request(lease, { signal: this.leaseAbort.signal }, () => {
      if (this.leaseAbort.signal.aborted) return;
      // The script URL (hashed in production) isolates different app versions.
      const worker = new SharedWorker(new URL('./pdfium-worker', import.meta.url), { type: 'module' });
      this.worker = worker;
      worker.addEventListener('error', this.onError);
      worker.port.addEventListener('message', this.onMessage);
      worker.port.addEventListener('messageerror', this.onMessageError);
      worker.port.start();
      this.onVisibility();
      worker.port.postMessage({ type: 'init', options, lease });
      return new Promise<void>(resolve => { this.releaseLease = resolve; });
    });
  }

  private readonly onPageHide = (event: PageTransitionEvent) => {
    if (event.persisted) this.worker?.port.postMessage({ type: 'visibility', visible: false });
    else this.terminate();
  };

  private readonly onVisibility = () => {
    this.worker?.port.postMessage({ type: 'visibility', visible: document.visibilityState === 'visible' });
  };

  private readonly onMessage = (event: MessageEvent) => {
    if (event.data?.type === 'error') {
      this.fail(event.data.error || 'Shared PDF worker initialization failed.');
      return;
    }
    if (event.data?.type === 'ready') clearTimeout(this.startupTimer);
    this.dispatchEvent(new MessageEvent('message', { data: event.data }));
  };

  private readonly onError = (event: Event) => {
    this.fail(event instanceof ErrorEvent && event.message ? event.message : 'Shared PDF worker failed.');
  };

  private readonly onMessageError = () => this.fail('Could not read a message from the shared PDF worker.');

  private fail(message: string) {
    if (this.leaseAbort.signal.aborted) return;
    this.terminate();
    this.dispatchEvent(new ErrorEvent('error', { message }));
  }

  postMessage(message: unknown) {
    if (!this.worker) return false;
    this.worker.port.postMessage(message);
    return true;
  }

  terminate() {
    if (this.leaseAbort.signal.aborted) return;
    this.leaseAbort.abort();
    clearTimeout(this.startupTimer);
    window.removeEventListener('pagehide', this.onPageHide);
    window.removeEventListener('pageshow', this.onVisibility);
    document.removeEventListener('visibilitychange', this.onVisibility);
    if (this.worker) {
      const { port } = this.worker;
      this.worker.removeEventListener('error', this.onError);
      port.removeEventListener('message', this.onMessage);
      port.removeEventListener('messageerror', this.onMessageError);
      port.postMessage({ type: 'disconnect' });
      port.close();
      this.worker = undefined;
    }
    this.releaseLease?.();
    this.releaseLease = undefined;
  }
}
