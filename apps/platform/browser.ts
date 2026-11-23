import { platform as chromePlatform } from './chrome';
import { platform as launcherPlatform } from './launcher';
import { browserCapabilities } from './browser-capabilities';
import type { ViewerPlatform } from './types';

/**
 * The desktop daemon serves registered PDFs under /read/. The Chrome
 * extension uses the same viewer bundle with its own adapter.
 */
const isLauncher = window.location.hostname === 'pdf.ts.localhost'
  || window.location.pathname.startsWith('/read/');
const isChromeExtension = window.location.protocol === 'chrome-extension:';

export const platform: ViewerPlatform = isChromeExtension
  ? chromePlatform
  : isLauncher
    ? launcherPlatform
    : { ...browserCapabilities, async loadInitialDocument() { return undefined; } };
