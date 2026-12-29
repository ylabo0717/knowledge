import { defineConfig } from 'vitest/config';
import { timeouts } from '../../vitest.shared.ts';

/**
 * oracle-gaps（本物のコードに 1 か所ずつ誤りを入れ、照合が見つけるかを調べる）のための設定。
 * vitest.config.ts は projects に分けてあり、oracle-gaps が受け付けないので分ける。使い方は .claude/skills/formal-verification
 */
export default defineConfig({
  // vitest.config.ts と同じ理由で、部品（.tsx）をここで変換する
  oxc: { jsx: { runtime: 'automatic' } },
  test: { ...timeouts, include: ['**/*.oracle.test.{ts,tsx}'], setupFiles: ['./vitest.setup.ts'] },
});
