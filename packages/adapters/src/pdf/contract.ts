import { readFile } from 'node:fs/promises';
import type { ContentReader } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** 1 ページに Hello knowledge と書いた PDF。相互参照表は省く（読む側が作り直す） */
const pdf = new TextEncoder().encode(`%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 600 600] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj
4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
5 0 obj << /Length 46 >>
stream
BT /F1 24 Tf 72 300 Td (Hello knowledge) Tj ET
endstream endobj
trailer << /Size 6 /Root 1 0 R >>
%%EOF
`);

/** 接続口 ContentReader の約束。どこで読んでも同じ結果になる */
export function describeContentReader(name: string, open: () => Promise<ContentReader>): void {
  describe(`ContentReader: ${name}`, () => {
    it('文字だけのファイルは、文字を返し、pdf は null。文字の中の NUL は除く', async () => {
      const reader = await open();
      expect(await reader.read(new TextEncoder().encode('手\u0000順'), 'text/plain')).toEqual({
        text: '手順',
        pdf: null,
      });
    });

    it('PDF は、文字とページ数と WebP の表紙を返す', async () => {
      const reading = await (await open()).read(pdf, 'application/pdf');
      if (reading === null || reading === 'interrupted') throw new Error('読めなかった');
      expect(reading.text).toBe('Hello knowledge');
      expect(reading.pdf).toMatchObject({ pageCount: 1, cover: { width: 480 } });
      const webp = reading.pdf?.cover.bytes ?? new Uint8Array();
      expect(String.fromCharCode(...webp.subarray(0, 4), ...webp.subarray(8, 12))).toBe('RIFFWEBP');
    });

    it('壊れたファイルは null', async () => {
      const docx = new Uint8Array(
        await readFile(new URL('./samples/manual.docx', import.meta.url)),
      );
      expect(await (await open()).read(docx.subarray(0, docx.length / 2), DOCX)).toBeNull();
    });
  });
}
