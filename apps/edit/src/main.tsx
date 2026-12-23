import { render } from 'preact';
import { configureMermaidFrame } from '@sprigedit/markdown-editor';
import { initEditorCore } from '@sprigedit/editor';
import { isTauri } from '@tauri-apps/api/core';
import '@sprigedit/markdown-editor/theme.css';
import './style.css';
import { App, prepareRecovery } from './app';
try {
  configureMermaidFrame(new URL('./mermaid-frame.html', window.location.href).href);
  await Promise.all([initEditorCore(), prepareRecovery()]);
  render(<App />, document.getElementById('app')!);
  if (!isTauri() && import.meta.env.PROD && 'serviceWorker' in navigator) {
    void navigator.serviceWorker.register('./sw.js').catch(() => undefined);
  }
} catch (error) {
  const target = document.getElementById('app')!;
  target.textContent = `Sprig Edit could not start. Your recovery data is unchanged. ${error instanceof Error ? error.message : String(error)}`;
}
