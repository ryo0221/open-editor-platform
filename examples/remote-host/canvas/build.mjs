import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
export const alias = Object.fromEntries(
  ['react', 'react-dom', 'lucide-react'].map((name) => [
    name,
    dirname(createRequire(import.meta.url).resolve(name + '/package.json')),
  ]),
);
export async function browserAssets(entry = 'view.jsx') {
  const result = await build({
    absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
    alias,
    entryPoints: [entry],
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
    outdir: 'out',
    jsx: 'automatic',
    minify: true,
    legalComments: 'inline',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  return Object.fromEntries(
    result.outputFiles.map((file) => [file.path.split('.').at(-1), file.text]),
  );
}
