import type { ComponentChildren } from 'preact';
const paths: Record<string, ComponentChildren> = {
  new: (
    <>
      <path d="M5 2h8l4 4v14H5z" />
      <path d="M13 2v5h4M8 13h6M11 10v6" />
    </>
  ),
  open: (
    <>
      <path d="M3 7V4h6l2 3h9v3M2 10h19l-3 9H4z" />
    </>
  ),
  folder: <path d="M3 5h6l2 3h10v12H3z" />,
  save: (
    <>
      <path d="M3 3h15l3 3v15H3z" />
      <path d="M7 3v6h9V3M7 21v-8h10v8" />
    </>
  ),
  link: (
    <>
      <path d="m9 8 3-3a4 4 0 0 1 6 6l-3 3M13 16l-3 3a4 4 0 0 1-6-6l3-3M8 15l8-8" />
    </>
  ),
  table: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="1" />
      <path d="M3 9h18M3 15h18M9 3v18M15 3v18" />
    </>
  ),
  find: (
    <>
      <circle cx="10" cy="10" r="7" />
      <path d="m15 15 6 6" />
    </>
  ),
  close: <path d="m6 6 12 12M6 18 18 6" />,
  panel: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="1" />
      <path d="M9 3v18" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 10v7M12 6v1" />
    </>
  ),
};
export function Icon({ name }: { name: string }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}
