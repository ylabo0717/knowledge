// 「使い方」（/help）の本文が指す画像を、packages/manual/images から public/manual/ へ写す。
// 本文と画像を同じ所に置いて一緒に直すため、写しはリポジトリに入れない（.gitignore）。pnpm dev と pnpm build の前に走る
import { cpSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));

rmSync(path('../public/manual'), { recursive: true, force: true });
cpSync(path('../../../packages/manual/images'), path('../public/manual'), { recursive: true });
