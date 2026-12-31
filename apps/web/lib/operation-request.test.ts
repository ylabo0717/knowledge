import { contract, requestableOperation } from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { jaNoteWords, wordsIn } from '../i18n/testing';
import { HIDDEN_INPUT, isLabeled, type RequestWords, requestRows } from './operation-request';

const words: RequestWords & { untitled: string } = {
  t: wordsIn('OperationRequest'),
  permission: wordsIn('TokenPermission'),
  editorMode: wordsIn('EditorMode'),
  mails: wordsIn('MailSettings'),
  formatDateTime: jaNoteWords.formatDateTime,
  untitled: jaNoteWords.displayTitle(''),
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
      [],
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
        [],
        { tokenId: 't', selected: [{ id: 'n', revision: 1 }], force: true, note: 'x' },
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
    const rows = requestRows([row('restoredNote', null), row('note', '')], {}, words);
    expect(rows.map(({ value }) => value)).toEqual(['なし', '無題']);
  });

  it('変更する項目にはいまの値を添え、書かずに空になる項目も見せる', () => {
    const row = (field: 'bio' | 'affiliation' | 'locale', value: string | null) => ({
      field,
      value,
      detail: null,
    });
    const rows = requestRows(
      [row('affiliation', '開発'), row('bio', null), row('locale', 'ja')],
      { locale: 'en', introduction: { bio: '一言' } },
      words,
    );
    expect(rows).toEqual([
      { label: '所属や役割', value: 'なし', detail: 'いまは 開発' },
      { label: 'ひとこと', value: '一言', detail: 'いまは なし' },
      { label: '言語', value: 'English', detail: 'いまは 日本語' },
    ]);
  });
});
