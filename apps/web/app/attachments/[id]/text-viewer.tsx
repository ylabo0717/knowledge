'use client';

import { useEffect, useState } from 'react';
import { Highlighted } from '../../highlighted';
import { takeAttachmentPatterns } from '../../search/attachment-link';

export function TextViewer({
  id,
  source,
  text,
}: {
  id: string;
  source: string | undefined;
  text: string;
}) {
  const [patterns, setPatterns] = useState<readonly string[]>([]);
  useEffect(() => {
    const match = takeAttachmentPatterns(source, id);
    if (match.length) setPatterns(match);
  }, [id, source]);
  return (
    <pre className="wrap-anywhere whitespace-pre-wrap">
      <Highlighted text={text} patterns={patterns} />
    </pre>
  );
}
