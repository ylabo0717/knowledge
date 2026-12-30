/** 手元の目次の表示だけを写す。見出しや読めない章の内部IDを控えに含めない。 */
export function bookBackup(
  title: string,
  description: string,
  rows: readonly { kind: 'heading' | 'note'; label: string }[],
): string {
  let chapter = 0;
  const lines = rows.map((row) =>
    row.kind === 'heading' ? row.label : `${++chapter}. ${row.label}`,
  );
  return [title, description, lines.join('\n')].filter(Boolean).join('\n\n');
}
