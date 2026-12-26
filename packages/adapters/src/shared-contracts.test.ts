import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/**
 * 実装が 2 つ以上ある接続口は、どの実装も同じ共通テスト（contract.ts の describe…）を通す。通さない実装は約束からずれても気づけず、
 * とくにテスト用の実装がずれると、中核のテストが本物では起きない振る舞いを確かめることになる
 */
const sources = readdirSync(import.meta.dirname, { recursive: true, encoding: 'utf8' })
  .filter((path) => path.endsWith('.ts') && !path.startsWith('testing/'))
  .map((path) => ({ path, text: readFileSync(`${import.meta.dirname}/${path}`, 'utf8') }));
const tests = sources.filter(({ path }) => path.endsWith('.test.ts'));

/** 接続口ごとの、実装のクラスの名前 */
const implementations = new Map<string, string[]>();
for (const { text } of sources) {
  for (const [, name = '', port = ''] of text.matchAll(/^export class (\w+) implements (\w+)/gm)) {
    implementations.set(port, [...(implementations.get(port) ?? []), name]);
  }
}

/** 接続口を受け取る共通テストの名前 */
const contractsOf = (port: string) =>
  sources
    .filter(
      ({ path, text }) => /contract\.ts$/.test(path) && new RegExp(`\\b${port}\\b`).test(text),
    )
    .flatMap(({ text }) => [...text.matchAll(/^export function (describe\w+)/gm)])
    .map(([, name = '']) => name);

it('実装が 2 つ以上ある接続口は、どの実装も共通テストを通す', () => {
  const missing = [...implementations].flatMap(([port, names]) => {
    if (names.length < 2) return [];
    const contracts = contractsOf(port);
    const passes = (name: string) =>
      tests.some(
        ({ text }) =>
          new RegExp(`\\b${name}\\b`).test(text) &&
          contracts.some((contract) => text.includes(`${contract}(`)),
      );
    return names
      .filter((name) => !passes(name))
      .map((name) => `${port} の共通テスト（contract.ts）を ${name} でも走らせる`);
  });
  expect(missing).toEqual([]);
  // 実装を 1 つも見つけられない書き方に変わったら気づけるようにする
  expect(implementations.get('NoteRepository')).toHaveLength(2);
});
