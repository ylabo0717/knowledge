import { contract, requestableOperation } from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { jaNoteWords, wordsIn } from '../i18n/testing';
import { HIDDEN_INPUT, isLabeled, type RequestWords, requestRows } from './operation-request';

const words: RequestWords = {
  t: wordsIn('OperationRequest'),
  permission: wordsIn('TokenPermission'),
  editorMode: wordsIn('EditorMode'),
  mails: wordsIn('MailSettings'),
  formatDateTime: jaNoteWords.formatDateTime,
  displayTitle: jaNoteWords.displayTitle,
};

interface Schema {
  properties?: Record<string, Schema>;
  items?: Schema;
  anyOf?: Schema[];
}

/** 入力の形にある、すべての項目の場所 */
function paths(schema: Schema, path = ''): string[] {
  const { properties, items } =
    [schema, ...(schema.anyOf ?? [])].find((one) => one.properties ?? one.items) ?? {};
  if (properties) {
    return Object.entries(properties).flatMap(([name, child]) =>
      paths(child, path === '' ? name : `${path}.${name}`),
    );
  }
  return items ? paths(items, path) : [path];
}

const none = { target: [], current: null };

describe('依頼の内容の見せ方', () => {
  it.each(requestableOperation.options)(
    '%s の入力の項目には、名前を付けるか、見せないと決めてある',
    (operation) => {
      const procedure = operation
        .split('.')
        .reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], contract);
      const { inputSchema } = (procedure as { '~orpc': { inputSchema?: z.ZodType } })['~orpc'];
      const schema = z.toJSONSchema(inputSchema ?? z.object({}), {
        io: 'input',
        unrepresentable: 'any',
      }) as Schema;
      const unknown = paths(schema).filter(
        (path) => path !== '' && !isLabeled(path) && !HIDDEN_INPUT.has(path),
      );
      expect(unknown).toEqual([]);
    },
  );

  it('選択肢・日数・期間・オンオフを、画面の言葉にする', () => {
    const rows = requestRows(
      none,
      {
        name: '連携',
        scopes: ['notes:read'],
        expiresInDays: null,
        since: '2026-12-31T01:00:00Z',
        introduction: { affiliation: '', bio: '一言', interests: ['API', '検索'] },
        editorMode: 'live',
        locale: 'en',
        notificationMails: { published: 'off', like: false },
      },
      words,
    );
    expect(rows.map(({ label, value }) => `${label}: ${value}`)).toEqual([
      'トークンの名前: 連携',
      '権限: 読み取りのみ',
      '有効期限: 無期限',
      '対象の期間: 2026/12/31 10:00 JST 以降',
      '所属や役割: なし',
      'ひとこと: 一言',
      '最近の興味: API、検索',
      'エディターの表示: 記法をカーソルのある行だけに表示',
      '言語: English',
      '新しいノート: 受け取らない',
      '自分のノートやコメントへのいいね: オフ',
    ]);
  });

  it('ID と確認した番号は見せず、知らない項目は隠さずにそのまま見せる', () => {
    expect(
      requestRows(
        none,
        { baseNoteIds: ['n'], selected: [{ id: 'n', revision: 1 }], force: true, note: 'x' },
        words,
      ),
    ).toEqual([
      { label: 'force', value: 'true' },
      { label: 'note', value: 'x' },
    ]);
  });

  it('対象がないことと、題のないノートを見分けられる', () => {
    const row = (field: 'note' | 'restoredNote', value: string | null) => ({
      field,
      value,
      detail: null,
    });
    const rows = requestRows(
      { target: [row('restoredNote', null), row('note', '')], current: null },
      { params: { id: 'n' } },
      words,
    );
    expect(rows.map(({ value }) => value)).toEqual(['なし', '無題']);
  });

  it('変更する項目にはいまの値を添え、書かずに空になる項目も見せる', () => {
    const rows = requestRows(
      {
        target: [],
        current: {
          introduction: { affiliation: '開発', bio: '', interests: ['API', '検索'] },
          locale: 'ja',
          editorMode: null,
          notificationMails: { like: true },
        },
      },
      {
        locale: 'en',
        editorMode: 'live',
        introduction: { bio: '一言', interests: ['API'] },
        notificationMails: { like: false },
      },
      words,
    );
    expect(rows).toEqual([
      { label: '所属や役割', value: 'なし', detail: '現在: 開発' },
      { label: 'ひとこと', value: '一言', detail: '現在: なし' },
      { label: '最近の興味', value: 'API', detail: '現在: API、検索' },
      {
        label: 'エディターの表示',
        value: '記法をカーソルのある行だけに表示',
        detail: '現在: なし',
      },
      { label: '言語', value: 'English', detail: '現在: 日本語' },
      { label: '自分のノートやコメントへのいいね', value: 'オフ', detail: '現在: オン' },
    ]);
  });

  it('対象の名前を読めないときは、ID を見せる', () => {
    expect(requestRows(none, { params: { id: 'n-1' } }, words)).toEqual([
      { label: '対象の ID', value: 'n-1' },
    ]);
  });
});
