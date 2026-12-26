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

/** 共通テストの名前は describe＋接続口の名前にする。ほかの接続口と一緒に確かめるものだけをここに書く */
const CONTRACTS = new Map([
  // 接続先を渡して送る口は、接続先を決めて Mailer にして通す
  ['MailSender', 'describeMailer'],
  // ユーザーのモジュールの、ユーザーの変更と同じトランザクションで書くもの
  ['AuditLogRepository', 'describeUserRepository'],
  ['SiteSettingsRepository', 'describeUserRepository'],
]);

it('実装が 2 つ以上ある接続口は、どの実装も共通テストを通す', () => {
  const missing = [...implementations].flatMap(([port, names]) => {
    if (names.length < 2) return [];
    const contract = CONTRACTS.get(port) ?? `describe${port}`;
    const callers = tests.filter(({ text }) => text.includes(`${contract}(`));
    const calls = callers.flatMap(({ text }) => text.split(`${contract}(`).slice(1)).length;
    const unused = names.filter(
      (name) => !callers.some(({ text }) => new RegExp(`\\b${name}\\b`).test(text)),
    );
    return [
      ...unused.map((name) => `${name} も ${contract} に通す`),
      // 1 つのファイルで多くの実装を確かめるので、呼び忘れは回数でも見る
      ...(calls < names.length ? [`${names.join('・')} の数だけ ${contract} を呼ぶ`] : []),
    ];
  });
  expect(missing).toEqual([]);
  // 実装を 1 つも見つけられない書き方に変わったら気づけるようにする
  expect(implementations.get('NoteRepository')).toHaveLength(2);
});
