// PDF のビューア（app/attachments/[id]/pdf-viewer.tsx）の PDF.js が読みに来るファイルを、pdfjs-dist から public/pdfjs/ へ写す。
// PDF に埋め込まれていない文字の対応表（cmaps）・標準のフォント・画像の復号器（wasm とその代わりの JavaScript）・色の定義。
// 写しは pdfjs-dist の版に合わせて作り直すので、リポジトリには入れない（.gitignore）。pnpm dev と pnpm build の前に走る
import { cpSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const target = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'pdfjs');

rmSync(target, { recursive: true, force: true });
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  cpSync(join(source, dir), join(target, dir), { recursive: true });
}
