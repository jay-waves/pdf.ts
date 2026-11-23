import { browserCapabilities } from './browser-capabilities';
import { getFileNameFromUrl, parseUrl } from '../shared/url';
import {
  createBrowserWriter,
  pickPdfFileHandle,
  readStoredFileHandle,
  requestWritePermission,
} from './browser-file-handle';
import type { PdfFileHandle, ViewerPlatform } from './types';

let activeDocumentUrl: string | undefined;
type ChromeGlobal = typeof globalThis & {
  chrome: {
    tabs: {
      create(options: { url: string }): Promise<unknown>;
    };
  };
};

class ChromePdfFileHandle implements PdfFileHandle {
  private nativeHandle?: FileSystemFileHandle;

  constructor(
    private readonly sourceUrl: string,
    readonly name: string,
  ) {}

  private async resolveHandle() {
    if (
      this.nativeHandle &&
      await requestWritePermission(this.nativeHandle)
    ) {
      return this.nativeHandle;
    }

    const storedHandle = await readStoredFileHandle(this.sourceUrl);
    if (storedHandle && await requestWritePermission(storedHandle)) {
      this.nativeHandle = storedHandle;
      return storedHandle;
    }

    const pickedHandle = await pickPdfFileHandle();
    if (pickedHandle.name !== this.name) {
      throw new DOMException(`Please select the original PDF (${this.name}).`, 'InvalidStateError');
    }
    if (!(await requestWritePermission(pickedHandle))) return null;

    this.nativeHandle = pickedHandle;
    return pickedHandle;
  }

  async prepareWrite() {
    const handle = await this.resolveHandle();
    return handle ? createBrowserWriter(handle, this.sourceUrl) : null;
  }
}

function getDocumentUrl() {
  const params = new URLSearchParams(window.location.search);
  const file = params.get('file');
  if (!file) return undefined;

  const url = parseUrl(file);
  return url?.protocol === 'file:' && url.pathname.toLowerCase().endsWith('.pdf')
    ? file
    : undefined;
}

export const platform: ViewerPlatform = {
  ...browserCapabilities,
  async loadInitialDocument() {
    const url = getDocumentUrl();
    activeDocumentUrl = url;
    if (!url) return;
    const name = getFileNameFromUrl(url) ?? 'document.pdf';
    return {
      resource: { url, sharedIdentity: url },
      key: url,
      name,
      fileHandle: new ChromePdfFileHandle(url, name),
    };
  },
  openExternal(url) {
    const target = parseUrl(url, activeDocumentUrl ?? window.location.href);
    if (!target || !['file:', 'http:', 'https:'].includes(target.protocol)) return;
    void (globalThis as ChromeGlobal).chrome.tabs.create({ url: target.href });
  },
};
