import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

await build({
  root: rootDir,
  configFile: false,
  logLevel: 'info',
  ssr: {
    noExternal: true,
    external: ['express', 'pg', 'dotenv', 'dotenv/config', '@google/genai'],
  },
  build: {
    ssr: path.resolve(rootDir, 'server/vercel-entry.ts'),
    outDir: path.resolve(rootDir, 'api'),
    emptyOutDir: true,
    copyPublicDir: false,
    minify: false,
    sourcemap: false,
    target: 'node22',
    rolldownOptions: {
      external: [
        'express',
        'pg',
        'dotenv',
        'dotenv/config',
        '@google/genai',
        /^node:/,
      ],
      output: {
        format: 'es',
        entryFileNames: 'index.js',
        codeSplitting: false,
      },
    },
  },
});
