import { get, set } from 'idb-keyval';
import type { ReadingProgress, ViewerPlatform } from './types';

const readingKey = (documentKey: string) => `pdf-ts-reading-progress-v2:${documentKey}`;
async function writeReadingProgress(documentKey: string, progress: ReadingProgress) {
  await set(readingKey(documentKey), progress);
}

function getPreference(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function setPreference(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Preferences remain effective for the current React state.
  }
}

export const browserPersistence = {
  getPreference,
  setPreference,
  readReadingProgress(documentKey: string) {
    return get<ReadingProgress>(readingKey(documentKey));
  },
  writeReadingProgress,
} satisfies Pick<
  ViewerPlatform,
  'getPreference' | 'setPreference' | 'readReadingProgress' | 'writeReadingProgress'
>;
