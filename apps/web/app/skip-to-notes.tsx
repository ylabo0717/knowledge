'use client';

import { usePathname } from 'next/navigation';

export function SkipToNotes({ label }: { label: string }) {
  if (usePathname() !== '/') return null;
  return (
    <a
      href="#notes-list"
      className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-20 focus:rounded-card focus:bg-bg focus:p-3"
    >
      {label}
    </a>
  );
}
