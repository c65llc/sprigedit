import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/**
 * The Content-Security-Policy the editor runs under, written into each built
 * page. Build only: the dev server injects inline scripts and a websocket that
 * a strict policy would block. The e2e suite runs against the build, so a
 * change that needs a looser policy fails there. The README explains each
 * directive.
 */
export const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

const contentSecurityPolicy = (): Plugin => ({
  name: 'demo-csp',
  apply: 'build',
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
  ],
});

export default defineConfig({
  plugins: [contentSecurityPolicy()],
  build: {
    rollupOptions: {
      input: {
        react: resolve(import.meta.dirname, 'index.html'),
        preact: resolve(import.meta.dirname, 'preact.html'),
        vue: resolve(import.meta.dirname, 'vue.html'),
        reading: resolve(import.meta.dirname, 'reading.html'),
      },
    },
  },
});
