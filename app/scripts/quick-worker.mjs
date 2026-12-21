import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';

// Only native system controls load this local bundle. The platform supplies its transport.
export function buildQuickWorker(write = true, platform = 'android') {
  const harmony = platform === 'harmony';
  return build({
    configFile: false, publicDir: false, logLevel: write ? 'info' : 'silent',
    define: harmony ? { QuickHost: 'widgetHost', crypto: 'widgetEnvironment.crypto', TextEncoder: 'widgetEnvironment.TextEncoder',
      atob: 'widgetEnvironment.atob', btoa: 'widgetEnvironment.btoa' } : undefined,
    resolve: { alias: [{ find: './liveHttp', replacement: resolve('native/quick/http.ts') }] },
    build: { target: 'es2019', outDir: 'dist/native', emptyOutDir: false, write,
      rollupOptions: harmony ? { output: { intro: 'let widgetHost, widgetEnvironment;' } } : undefined,
      lib: { entry: resolve(harmony ? 'native/quick/harmony.ts' : platform === 'ios' ? 'native/quick/ios.ts' : 'native/quick/worker.ts'),
        name: 'LeapDirect', formats: [harmony ? 'es' : 'iife'], fileName: () => harmony ? 'WidgetWorker.js' : 'quick.js' } },
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await buildQuickWorker(true, process.argv[2]);
