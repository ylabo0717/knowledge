'use client';

import Link from 'next/link';
import { textLink } from '../styles';

interface Match {
  id: string;
  source: string;
  patterns: readonly string[];
}

let lastMatch: Match | undefined;

export function takeAttachmentPatterns(source: string | undefined, id: string): readonly string[] {
  const match = lastMatch;
  lastMatch = undefined;
  return match && match.source === source && match.id === id ? match.patterns : [];
}

export function AttachmentLink({ filename, ...match }: Match & { filename: string }) {
  return (
    <Link
      href={`/attachments/${encodeURIComponent(match.id)}?source=${encodeURIComponent(match.source)}`}
      className={textLink}
      onNavigate={() => {
        lastMatch = match;
      }}
    >
      {filename}
    </Link>
  );
}
