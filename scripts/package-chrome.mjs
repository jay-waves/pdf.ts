/**
 * Run pnpm compile, then pnpm package:chrome. Copies release/web plus the
 * extension manifest, service worker and icons into release/chrome-extension and
 * writes a ZIP in release/. Extract it and load unpacked via chrome://extensions.
 */
import {
  cpSync,
  createWriteStream,
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { relative, resolve } from 'node:path';
import yazl from 'yazl';

const repoRoot = resolve(import.meta.dirname, '..');
const releaseDir = resolve(repoRoot, 'release');
const viewerDir = resolve(releaseDir, 'web');
const extensionDir = resolve(releaseDir, 'chrome-extension');
const packageJson = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8'));

if (!existsSync(resolve(viewerDir, 'index.html'))) {
  throw new Error('Run pnpm compile first.');
}

rmSync(extensionDir, { recursive: true, force: true });
cpSync(viewerDir, extensionDir, { recursive: true });
cpSync(resolve(repoRoot, 'packaging', 'chrome', 'service-worker.js'), resolve(extensionDir, 'service-worker.js'));

const manifest = JSON.parse(readFileSync(resolve(repoRoot, 'packaging', 'chrome', 'manifest.json'), 'utf8'));
manifest.version = packageJson.version;
writeFileSync(
  resolve(extensionDir, 'manifest.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
);

for (const size of [16, 32, 48, 128]) {
  cpSync(
    resolve(repoRoot, 'assets', `icon-${size}.png`),
    resolve(extensionDir, `icon-${size}.png`),
  );
}

const archivePath = resolve(releaseDir, `pdf-ts-chrome-v${packageJson.version}.zip`);

const zip = new yazl.ZipFile();
function addDirectory(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) addDirectory(path);
    else if (entry.isFile()) {
      zip.addFile(path, relative(extensionDir, path).replaceAll('\\', '/'));
    }
  }
}
const temporary = archivePath + '.tmp';
zip.on('error', error => zip.outputStream.destroy(error));
try {
  addDirectory(extensionDir);
  const writing = pipeline(zip.outputStream, createWriteStream(temporary));
  zip.end();
  await writing;
  renameSync(temporary, archivePath);
} finally {
  rmSync(temporary, { force: true });
}

for (const entry of readdirSync(releaseDir)) {
  if (resolve(releaseDir, entry) !== archivePath && /^pdf-ts-chrome-v.+\.zip$/u.test(entry)) {
    rmSync(resolve(releaseDir, entry), { force: true });
  }
}
console.log(`Packaged ${archivePath}`);
