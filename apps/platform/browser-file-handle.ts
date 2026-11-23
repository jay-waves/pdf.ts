import type { PdfWritePlan, PdfWriteResult } from '../shared/pdf-file';
import { createSHA256 } from 'hash-wasm';
import { get, update } from 'idb-keyval';
import { downloadPdf } from './browser-download';
import type { PdfFileHandle } from './types';

const FILE_HANDLES_KEY = 'pdf-ts-file-handles-v3';
type FileHandleStore = Record<string, FileSystemFileHandle>;

export async function readStoredFileHandle(key: string) {
  return (await get<FileHandleStore>(FILE_HANDLES_KEY))?.[key];
}

async function storeFileHandle(key: string, handle: FileSystemFileHandle) {
  await update<FileHandleStore>(FILE_HANDLES_KEY, (store) => ({
    ...(store && typeof store === 'object' ? store : {}),
    [key]: handle,
  }));
}

export async function requestWritePermission(handle: FileSystemFileHandle) {
  const options: FileSystemHandlePermissionDescriptor = { mode: 'readwrite' };
  const current = await handle.queryPermission(options);
  return current === 'granted' ||
    await handle.requestPermission(options) === 'granted';
}

export async function pickPdfFileHandle() {
  const [handle] = await window.showOpenFilePicker({
    id: 'pdf-file',
    startIn: 'documents',
    types: [{ description: 'PDF Document', accept: { 'application/pdf': ['.pdf'] } }],
    excludeAcceptAllOption: true,
    multiple: false,
  });
  return handle;
}

export function createDownloadWriter(fileName: string) {
  return {
    async writeShared(plan: PdfWritePlan): Promise<PdfWriteResult> {
      downloadPdf(plan.data, fileName);
      return { status: 'copy' };
    },
  };
}

export function createBrowserWriter(
  nativeHandle: FileSystemFileHandle,
  storageKey?: string,
) {
  const remember = async () => {
    if (storageKey) {
      try { await storeFileHandle(storageKey, nativeHandle); }
      catch (error) { console.warn('[pdf-ts] The PDF was saved, but its persistent file handle was not.', error); }
    }
  };
  return {
    async writeShared(plan: PdfWritePlan): Promise<PdfWriteResult> {
      if (plan.destination === 'copy') {
        downloadPdf(plan.data, nativeHandle.name);
        return { status: 'copy' };
      }
      const before = await nativeHandle.getFile();
      if (await fingerprintFile(before) !== plan.expectedVersion) {
        return { status: window.confirm('This PDF changed on disk. Download your edits as a separate copy?') ? 'retry-copy' : 'cancelled' };
      }
      const writable = await nativeHandle.createWritable({ keepExistingData: false });
      const size = plan.data.byteLength;
      try {
        await writable.write(plan.data);
        await writable.truncate(size);
        await writable.close();
      } catch (error) {
        await writable.abort().catch(() => {});
        throw error;
      }
      const after = await nativeHandle.getFile();
      if (after.size !== size || await fingerprintFile(after) !== plan.outputVersion) {
        throw new Error('The PDF could not be verified after writing.');
      }
      await remember();
      return { status: 'saved', version: plan.outputVersion };
    },
  };
}

export class BrowserPdfFileHandle implements PdfFileHandle {
  constructor(private readonly nativeHandle: FileSystemFileHandle) {}

  async prepareWrite() {
    if (!(await requestWritePermission(this.nativeHandle))) {
      const shouldDownload = window.confirm(
        'Write permission was not granted. Download a copy instead?',
      );
      if (!shouldDownload) return null;
      return createDownloadWriter(this.nativeHandle.name);
    }

    return createBrowserWriter(this.nativeHandle);
  }
}

/** Hash a file without another full-file ArrayBuffer in the renderer. */
async function fingerprintFile(file: Blob) {
  const hash = await createSHA256();
  const reader = file.stream().getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      hash.update(value);
    }
    return hash.digest();
  } finally { reader.releaseLock(); }
}
