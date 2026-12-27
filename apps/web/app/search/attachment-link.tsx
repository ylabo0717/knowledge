'use client';

import Link from 'next/link';
import { textLink } from '../styles';

interface Match {
  id: string;
  source: string;
  patterns: readonly string[];
}

let lastMatch: Match | undefined;

export function attachmentPatterns(source: string | undefined, id: string): readonly string[] {
  return lastMatch && lastMatch.source === source && lastMatch.id === id ? lastMatch.patterns : [];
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
