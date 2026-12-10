import { defineConfig } from 'vite';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
export default defineConfig({
  base: './',
  plugins: [
    {
      name: 'offline-app-shell',
      apply: 'build',
      closeBundle() {
        const directory = join(import.meta.dirname, 'dist');
        const assets = ['privacy.html', ...readdirSync(join(directory, 'assets')).map((name) => `assets/${name}`)];
        const digest = createHash('sha256');
        for (const name of ['index.html', ...assets]) digest.update(readFileSync(join(directory, name)));
        const version = digest.digest('hex').slice(0, 16);
        const worker = readFileSync(join(import.meta.dirname, 'public/sw.js'), 'utf8')
          .replace("'sprig-standalone-v1'", JSON.stringify(`sprig-standalone-${version}`))
          .replace('const PRECACHE = [];', `const PRECACHE = ${JSON.stringify(assets)};`);
        writeFileSync(join(directory, 'sw.js'), worker);
      },
    },
  ],
  define: { __SOURCE_REVISION__: JSON.stringify(revision) },
  server: { port: 1420, strictPort: true, host: '127.0.0.1' },
  build: { target: 'es2022' },
});
