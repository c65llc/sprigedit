// A single inline, hashed IIFE runs in an opaque-origin sandbox. It fetches no
// modules, fonts or network resources; all diagram dependencies are bundled.
import { build } from 'vite';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const result = await build({
  configFile: false,
  publicDir: false,
  build: {
    write: false,
    target: 'es2022',
    lib: { entry: resolve('src/diagram.ts'), name: 'SprigDiagram', formats: ['iife'] },
  },
});
const output = Array.isArray(result) ? result[0] : result;
const script = output.output.find((part) => part.type === 'chunk').code;
if (script.toLowerCase().includes('</script')) throw new Error('Unsafe script terminator in diagram bundle');
const hash = createHash('sha256').update(script).digest('base64');
const html = `<!doctype html><html><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'"><style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}svg{display:block;max-width:100%;height:auto}</style><title>Diagram</title></head><body><div id="au-mermaid-mount"></div><script>${script}</script></body></html>`;
writeFileSync('dist/mermaid-frame.html', html);
const worker = readFileSync('dist/sw.js', 'utf8');
const frameVersion = createHash('sha256').update(html).digest('hex').slice(0, 16);
writeFileSync(
  'dist/sw.js',
  worker
    .replace(/sprig-standalone-([a-f0-9]+)/, `sprig-standalone-$1-${frameVersion}`)
    .replace('const PRECACHE = [', 'const PRECACHE = ["mermaid-frame.html",'),
);
