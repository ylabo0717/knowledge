import { defineConfig } from 'vitest/config';
import { timeouts } from '../../vitest.shared.ts';

// 画面の検査も自動保存を呼ぶ。変異した自動保存を画面から繰り返し呼ばないよう、CI では別々に走らせる。
const autosave = 'lib/autosave*.oracle.test.{ts,tsx}';
const all = '**/*.oracle.test.{ts,tsx}';
const suite = process.env.WEB_ORACLE_SUITE;
const include =
  suite === 'autosave' ? [autosave] : suite === 'other' ? [all, `!${autosave}`] : [all];

/**
 * oracle-gaps（本物のコードに 1 か所ずつ誤りを入れ、照合が見つけるかを調べる）のための設定。
 * vitest.config.ts は projects に分けてあり、oracle-gaps が受け付けないので分ける。使い方は .claude/skills/formal-verification
 */
export default defineConfig({
  // vitest.config.ts と同じ理由で、部品（.tsx）をここで変換する
  oxc: { jsx: { runtime: 'automatic' } },
  test: { ...timeouts, include, setupFiles: ['./vitest.setup.ts'] },
});
