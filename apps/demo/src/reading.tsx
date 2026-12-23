// The read-only surface, with even line endings to switch on and off.
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createEvenLines } from '@sprigedit/editor';
import { Markdown } from '@sprigedit/markdown-editor-react';
import { renderBlock } from './render';
import '@sprigedit/markdown-editor/theme.css';
import './demo.css';

const evenLines = createEvenLines();

const SAMPLE = `# Down at the harbour

When we walked down to the harbour it was already late in the afternoon, and the boats that had gone out before breakfast were coming back one at a time. A man in a green jacket was **counting them aloud**, though nobody had asked him to, and he wrote each number in a small book.

I am not sure that a longer meeting would have helped us. We had the figures, we had the plan, and we had a week to finish it; what we did not have was [an agreement about who would make the last decision](https://example.com) when the two groups disagreed.

Set the \`reading_width\` option to change the measure. The default is 640 pixels, which gives about seventy characters per line at the normal text size, and *every app that embeds the editor* can choose its own value without touching the shared code.

- A list item is set in the same way when it is long enough to need more than one line, so that a page of notes reads as evenly as a page of prose does.
- A short one is left alone.
`;

function App(): React.JSX.Element {
  const [even, setEven] = useState(true);
  const [body, setBody] = useState(SAMPLE);
  return (
    <>
      <div className="demo-controls">
        <label>
          <input type="checkbox" checked={even} onChange={(event) => setEven(event.target.checked)} /> Even lines
        </label>
        <label>
          Your own Markdown file{' '}
          <input
            type="file"
            accept=".md,.markdown,.txt"
            onChange={(event) => void event.target.files?.[0]?.text().then(setBody)}
          />
        </label>
      </div>
      <main className="demo-reading">
        <Markdown body={body} render={renderBlock} aria-label="Document" {...(even ? { evenLines } : {})} />
      </main>
    </>
  );
}

createRoot(document.getElementById('app')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
