// Builds the OMI Android app's web layer: the full OMI web app, the Offline PDF Coach, the on-device
// runtime that replaces the desktop's local servers, and the background sync page.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { createRequire } from 'node:module';

const mobileRoot = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(mobileRoot, '..');
const frontendSrc = path.join(repoRoot, 'Frontend', 'src');
const coachServerDir = path.join(repoRoot, 'project', 'server');
const coachClientDir = path.join(repoRoot, 'project', 'client');
const runtime = path.join(mobileRoot, 'src', 'runtime');
const overrides = path.join(mobileRoot, 'src', 'overrides');

// The web app's styles (Tailwind + PostCSS) are configured in Frontend/, so load them from there.
const frontendRequire = createRequire(path.join(repoRoot, 'Frontend', 'package.json'));
const tailwindcss = frontendRequire('tailwindcss');
const autoprefixer = frontendRequire('autoprefixer');
const tailwindConfig = (await import(pathToFileURL(path.join(repoRoot, 'Frontend', 'tailwind.config.js')).href)).default;
const tailwind = tailwindcss({
  ...tailwindConfig,
  content: [path.join(repoRoot, 'Frontend', 'index.html'), path.join(frontendSrc, '**', '*.{js,jsx}').replace(/\\/gu, '/')],
});

const normalize = (file) => path.normalize(file).toLowerCase();

// Web-app modules that behave differently on the phone. Each override may still import the original.
const moduleOverrides = new Map([
  [path.join(frontendSrc, 'services', 'api', 'authApi.js'), path.join(overrides, 'authApi.js')],
  [path.join(frontendSrc, 'services', 'api', 'resumesApi.js'), path.join(overrides, 'resumesApi.js')],
  [path.join(frontendSrc, 'utils', 'localServiceUrl.js'), path.join(overrides, 'localServiceUrl.js')],
  // Phone design and performance.
  [path.join(frontendSrc, 'pages', 'IntroScreen.jsx'), path.join(overrides, 'IntroScreen.jsx')],
  [path.join(frontendSrc, 'components', 'layout', 'BackgroundVideo.jsx'), path.join(overrides, 'BackgroundVideo.jsx')],
  [path.join(frontendSrc, 'components', 'layout', 'OfflineBanner.jsx'), path.join(overrides, 'OfflineBanner.jsx')],
  [path.join(frontendSrc, 'components', 'layout', 'GuestBanner.jsx'), path.join(overrides, 'GuestBanner.jsx')],
].map(([original, replacement]) => [normalize(original), replacement]));

// Node built-ins and desktop-only packages used by the coach server, mapped to on-device versions.
const coachShims = {
  'node:fs/promises': path.join(runtime, 'node', 'vfs.js'),
  'fs/promises': path.join(runtime, 'node', 'vfs.js'),
  'node:fs': path.join(runtime, 'node', 'fs.js'),
  fs: path.join(runtime, 'node', 'fs.js'),
  'node:path': path.join(runtime, 'node', 'path.js'),
  path: path.join(runtime, 'node', 'path.js'),
  'node:crypto': path.join(runtime, 'node', 'crypto.js'),
  'node:perf_hooks': path.join(runtime, 'node', 'misc.js'),
  'node:url': path.join(runtime, 'node', 'misc.js'),
  'node:os': path.join(runtime, 'node', 'misc.js'),
  'node:child_process': path.join(runtime, 'node', 'misc.js'),
  'node:module': path.join(runtime, 'node', 'misc.js'),
  'node:string_decoder': path.join(runtime, 'node', 'misc.js'),
  express: path.join(runtime, 'express.js'),
  multer: path.join(runtime, 'multer.js'),
  '@napi-rs/canvas': path.join(runtime, 'shims', 'canvas.js'),
  'tesseract.js': path.join(runtime, 'shims', 'tesseract.js'),
  'pdfjs-dist/legacy/build/pdf.mjs': path.join(runtime, 'shims', 'pdfjs.js'),
};

// Coach server modules whose desktop implementation (processes, files, sockets) is replaced on device.
const coachModuleSwaps = {
  'env.js': path.join(runtime, 'coach', 'env.js'),
  'owner.js': path.join(runtime, 'coach', 'owner.js'),
  'speech.js': path.join(runtime, 'coach', 'speech.js'),
  'cloudinarySync.js': path.join(runtime, 'coach', 'cloudinarySync.js'),
};

function inside(directory, file) {
  return Boolean(file) && normalize(file).startsWith(normalize(directory + path.sep));
}

// The phone build talks about "this phone", not "this computer" (English copy).
function phoneWording() {
  const files = [path.join(frontendSrc, 'i18n', 'en.json'), path.join(coachClientDir, 'src', 'App.jsx')].map(normalize);
  return {
    name: 'omi-phone-wording',
    enforce: 'pre',
    transform(code, id) {
      if (!files.includes(normalize(id.split('?')[0]))) return null;
      return code
        .replace(/\bthis computer\b/gu, 'this phone')
        .replace(/\bThis computer\b/gu, 'This phone')
        .replace(/\byour computer\b/gu, 'your phone')
        .replace(/\bthe computer\b/gu, 'the phone');
    },
  };
}

function omiMobileResolver() {
  return {
    name: 'omi-mobile-resolver',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (source === 'virtual:pwa-register/react') return path.join(overrides, 'pwaRegister.js');
      const importerFile = importer?.split('?')[0];
      if (inside(coachClientDir, importerFile)) {
        // The coach's own PDF reader uses the polyfilled legacy pdf.js on older WebViews too.
        if (source === 'pdfjs-dist') return path.join(runtime, 'shims', 'pdfjs.js');
        if (source === 'pdfjs-dist/build/pdf.worker.min.mjs?url') return path.join(runtime, 'shims', 'pdf-worker-url.js');
      }
      if (inside(coachServerDir, importerFile)) {
        if (coachShims[source]) return coachShims[source];
        if (source.startsWith('./')) {
          const swap = coachModuleSwaps[source.slice(2)];
          if (swap) return swap;
        }
      }
      if (importerFile && source.startsWith('.')) {
        const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
        if (!resolved) return null;
        const replacement = moduleOverrides.get(normalize(resolved.id.split('?')[0]));
        if (replacement && normalize(importerFile) !== normalize(replacement)) return replacement;
        return resolved;
      }
      return null;
    },
  };
}

export default defineConfig({
  root: mobileRoot,
  base: '/',
  envDir: mobileRoot,
  publicDir: path.join(repoRoot, 'Frontend', 'public'),
  plugins: [omiMobileResolver(), phoneWording(), react()],
  css: { postcss: { plugins: [tailwind, autoprefixer] } },
  resolve: {
    // One React for the app and the phone overrides in Mobile/src.
    alias: [
      { find: /^react$/u, replacement: path.join(repoRoot, 'Frontend', 'node_modules', 'react', 'index.js') },
      { find: /^react\/jsx-runtime$/u, replacement: path.join(repoRoot, 'Frontend', 'node_modules', 'react', 'jsx-runtime.js') },
      { find: /^react\/jsx-dev-runtime$/u, replacement: path.join(repoRoot, 'Frontend', 'node_modules', 'react', 'jsx-dev-runtime.js') },
      { find: /^react-dom$/u, replacement: path.join(repoRoot, 'Frontend', 'node_modules', 'react-dom', 'index.js') },
      { find: /^react-dom\/client$/u, replacement: path.join(repoRoot, 'Frontend', 'node_modules', 'react-dom', 'client.js') },
      { find: /^react-router-dom$/u, replacement: path.join(repoRoot, 'Frontend', 'node_modules', 'react-router-dom') },
      { find: /^lucide-react$/u, replacement: path.join(repoRoot, 'Frontend', 'node_modules', 'lucide-react') },
    ],
  },
  define: {
    global: 'globalThis',
  },
  worker: { format: 'es' },
  build: {
    outDir: path.join(mobileRoot, 'dist'),
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      input: {
        app: path.join(mobileRoot, 'index.html'),
        coach: path.join(mobileRoot, 'coach', 'index.html'),
        sync: path.join(mobileRoot, 'background-sync.html'),
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5180,
    strictPort: true,
    fs: { allow: [repoRoot] },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.js'],
    setupFiles: ['tests/setup.js'],
    testTimeout: 30_000,
  },
});
