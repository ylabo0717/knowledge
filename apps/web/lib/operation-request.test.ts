import {
  contract,
  ownExportInput,
  ownRequestInputs,
  requestableOperation,
} from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { jaNoteWords, wordsIn } from '../i18n/testing';
import { isKnown, type RequestWords, requestRows } from './operation-request';

const words: RequestWords = {
  t: wordsIn('OperationRequest'),
  permission: wordsIn('TokenPermission'),
  editorMode: wordsIn('EditorMode'),
  mails: wordsIn('MailSettings'),
  visibility: wordsIn('Visibility'),
  role: wordsIn('UserRole'),
  users: wordsIn('Admin'),
  audit: wordsIn('AuditLogs'),
  deliveries: wordsIn('Deliveries'),
  settings: {
    general: wordsIn('GlobalSettingsForm'),
    guide: wordsIn('SiteGuideForm'),
    announcement: wordsIn('AnnouncementForm'),
    login: wordsIn('LoginSettingsForm'),
    sso: wordsIn('SsoSettingsForm'),
    mail: wordsIn('MailSettingsForm'),
    templates: wordsIn('MailTemplates'),
    semantic: wordsIn('SemanticSearchSettingsForm'),
    records: wordsIn('UsageRecordsForm'),
  },
  formatDateTime: jaNoteWords.formatDateTime,
  displayTitle: jaNoteWords.displayTitle,
};

interface Schema {
  writeOnly?: boolean;
  properties?: Record<string, Schema>;
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
}

/** 契約の外にある手続きの入力も足す */
const OWN_INPUTS: Record<string, z.ZodType> = {
  ...ownRequestInputs,
  'me.exportZip': ownExportInput,
};

/** 入力の形にある、すべての項目の場所。秘密の値は依頼では受け付けず、別の欄で入力するので除く */
function paths(schema: Schema, path = ''): string[] {
  if (schema.writeOnly) return [];
  if (schema.oneOf) return schema.oneOf.flatMap((one) => paths(one, path));
  const { properties, items } =
    [schema, ...(schema.anyOf ?? [])].find((one) => one.properties ?? one.items) ?? {};
  if (properties) {
    return Object.entries(properties).flatMap(([name, child]) =>
      paths(child, path === '' ? name : `${path}.${name}`),
    );
  }
  return items ? paths(items, path) : [path];
}

const none = { target: [], current: null, diffs: null };

describe('依頼の内容の見せ方', () => {
  it.each(requestableOperation.options)(
    '%s の入力の項目には、名前を付けるか、見せないと決めてある',
    (operation) => {
      const procedure = operation
        .split('.')
        .reduce<unknown>(
          (node, key) => (node as Record<string, unknown> | undefined)?.[key],
          contract,
        ) as { '~orpc': { inputSchema?: z.ZodType } } | undefined;
      const inputSchema = OWN_INPUTS[operation] ?? procedure?.['~orpc'].inputSchema;
      const schema = z.toJSONSchema(inputSchema ?? z.object({}), {
        io: 'input',
        unrepresentable: 'any',
      }) as Schema;
      const unknown = paths(schema).filter((path) => path !== '' && !isKnown(operation, path));
      expect(unknown).toEqual([]);
    },
  );

  it('選択肢・日数・期間・オンオフを、画面の言葉にする', () => {
    const rows = requestRows(
      'me.tokens.create',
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

  it('管理者の操作の値と、相手の状態を、管理の画面と同じ言葉にする', () => {
    const rows = (
      operation: Parameters<typeof requestRows>[0],
      input: unknown,
      target: Parameters<typeof requestRows>[1]['target'] = [],
    ) =>
      requestRows(operation, { ...none, target }, input, words).map(
        ({ label, value }) => `${label}: ${value}`,
      );
    expect(rows('admin.users.update', { role: 'admin' })).toEqual(['役割: 管理者']);
    expect(rows('admin.users.list', { q: '山', filter: 'disabled' })).toEqual([
      '検索の言葉: 山',
      'ユーザーの絞り込み: 無効',
    ]);
    expect(rows('admin.auditLogs', { action: 'note.read_by_admin' })).toEqual([
      '操作の種類: 管理者による閲覧',
    ]);
    const states = ['active', 'disabled', 'pending'].map((value) => ({
      field: 'userState' as const,
      value,
      detail: null,
    }));
    expect(rows('admin.users.enable', {}, states)).toEqual([
      'ユーザーの状態: 有効',
      'ユーザーの状態: 無効',
      'ユーザーの状態: 承認待ち',
    ]);
    const event = { field: 'event' as const, value: 'note.published', detail: null };
    expect(rows('admin.deliveries.retry', { id: 'e-1' }, [event])).toEqual(['イベント: 公開']);
    expect(rows('admin.webhooks.create', { url: 'https://hooks.example.com/' })).toEqual([
      '送り先の URL: https://hooks.example.com/',
    ]);
    // 登録する形にそろえる。見た目と違うホストに送る書き方がある
    expect(rows('admin.webhooks.create', { url: 'https://evil.example\\.example.com/k' })).toEqual([
      '送り先の URL: https://evil.example/.example.com/k',
    ]);
    // 終わったあとは API が対象を読まないので、依頼の入力で誰のことかを示す
    expect(rows('admin.users.transferNotes', { id: 'u-1', to: 'carol' })).toEqual([
      '対象の ID: u-1',
      '引き継ぐ人: carol',
    ]);
  });

  it('ID と確認した番号は見せず、知らない項目は隠さずにそのまま見せる', () => {
    expect(
      requestRows(
        'me.update',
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
      'me.update',
      { target: [row('restoredNote', null), row('note', '')], current: null, diffs: null },
      { params: { id: 'n' } },
      words,
    );
    expect(rows.map(({ value }) => value)).toEqual(['なし', '無題']);
  });

  it('公開する関係の相手が読めなくなったことと、関係をすべて外したことを見分けられる', () => {
    const fields = ['exceptedNote', 'supplementedNote', 'requiredNote', 'resolvedNote'] as const;
    const target = [...fields, 'relations' as const].map((field) => ({
      field,
      value: null,
      detail: null,
    }));
    const rows = requestRows('notes.publish', { ...none, target }, {}, words);
    expect(rows.map(({ label, value }) => `${label}: ${value}`)).toEqual([
      '例外の対象: 閲覧できなくなったノート',
      '補足の対象: 閲覧できなくなったノート',
      '前提となるノート: 閲覧できなくなったノート',
      '対策の対象: 閲覧できなくなったノート',
      'ほかのノートとの関係: なし',
    ]);
  });

  it('変更する項目にはいまの値を添え、書かずに空になる項目も見せる', () => {
    const rows = requestRows(
      'me.update',
      {
        ...none,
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

  it('設定は、変わる項目にだけいまの値を添え、長い文章は差分で見せる', () => {
    const mail = {
      host: 'mail.example.com',
      port: 587,
      security: 'starttls',
      username: '',
      fromAddress: 'a@example.com',
      fromName: '',
    };
    const input = { ...mail, port: 465, security: 'tls', base: mail };
    expect(
      requestRows('admin.mailSettings.update', { ...none, current: mail }, input, words),
    ).toEqual([
      { label: 'SMTP サーバー', value: 'mail.example.com', detail: '変更なし' },
      {
        label: '通信の暗号化',
        value: 'TLS（接続時から暗号化）',
        detail: '現在: STARTTLS（接続後に必ず暗号化）',
      },
      { label: 'ポート', value: '465', detail: '現在: 587' },
      { label: 'ユーザー名', value: 'なし', detail: '変更なし' },
      { label: '差出人のメールアドレス', value: 'a@example.com', detail: '変更なし' },
      { label: '差出人の名前', value: 'なし', detail: '変更なし' },
    ]);
    // 終了日時は、時差の書き方だけが違っても同じ
    const expiresAt = (offset: string) => ({ expiresAt: `2027-01-01T${offset}` });
    expect(
      requestRows(
        'admin.announcement.update',
        { ...none, current: expiresAt('00:00:00.000Z') },
        expiresAt('09:00:00+09:00'),
        words,
      ),
    ).toMatchObject([{ detail: '変更なし' }]);
    const lines = [
      { op: 'delete' as const, text: '前' },
      { op: 'insert' as const, text: '後' },
    ];
    const diffs = { ja: lines, en: [{ op: 'equal' as const, text: 'same' }] };
    const guide = { ja: '後', en: 'same', base: { ja: '前', en: 'same' } };
    expect(requestRows('admin.siteGuide.update', { ...none, diffs }, guide, words)).toEqual([
      { label: '日本語の案内', value: '後', lines },
      { label: '英語の案内', value: '変更なし' },
    ]);
  });

  it('「はじめての方へ」に表示するものは、いまの題で見せ、出ていなければわけを ID と一緒に見せる', () => {
    const label = '「はじめての方へ」に表示するノートか本';
    const rows = (startHere: unknown, target: Parameters<typeof requestRows>[1]['target'] = []) =>
      requestRows('admin.siteGuide.update', { ...none, target }, { startHere }, words);
    const row = { field: 'startHere', value: '最初に読む本', detail: 'b-1' } as const;
    expect(rows({ kind: 'book', id: 'b-1' }, [row])).toEqual([
      expect.objectContaining({ label, value: '最初に読む本' }),
    ]);
    expect(rows(null, [{ ...row, value: null, detail: null }])).toEqual([
      expect.objectContaining({ label, value: 'なし' }),
    ]);
    expect(rows({ kind: 'book', id: 'b-1' }, [{ ...row, value: null }])).toEqual([
      expect.objectContaining({
        label,
        value: '削除されたか、公開範囲が変わったため、表示されていません。',
        detail: 'b-1',
      }),
    ]);
    expect(rows({ kind: 'book', id: 'b-1' })).toEqual([{ label, value: 'b-1' }]);
  });

  it('つなぐ先の URL は、実際につなぐ形で見せる', () => {
    const issuer = (value: string) =>
      requestRows('admin.ssoSettings.update', none, { issuer: value }, words)[0]?.value;
    expect(issuer('https://idp.example.com')).toBe('https://idp.example.com');
    expect(issuer('https://idp.example.com/realms/A')).toBe('https://idp.example.com/realms/A');
    expect(issuer('https://idp.ex\u0430mple.com')).toBe('https://idp.xn--exmple-4nf.com/');
    for (const sent of [
      'https://evil.example\\.idp',
      'https://evil.example:443\\.idp',
      'https://evil.example:\\.idp',
      'https://evil.\texample\\.idp',
      'ht\ttps://evil.example\\.idp',
      '\u0001https://evil.example\\.idp',
      '\ufeffhttps://evil.example\\.idp',
    ]) {
      expect(issuer(sent)).toBe('https://evil.example/.idp');
    }
    const server = (value: string | null) =>
      requestRows(
        'admin.ssoSettings.check',
        { ...none, target: [{ field: 'server', value, detail: null }] },
        {},
        words,
      )[0]?.value;
    expect(server('https://evil.example\\.idp')).toBe('https://evil.example/.idp');
    expect(server('mail.example.com:587')).toBe('mail.example.com:587');
    expect(server(null)).toBe('なし');
    const lastDelivered = {
      field: 'lastDelivered' as const,
      value: '2027-01-01T00:00:00Z',
      detail: null,
    };
    expect(
      requestRows('admin.webhooks.delete', { ...none, target: [lastDelivered] }, {}, words),
    ).toMatchObject([{ label: '最後に届いた日時', value: '2027/01/01 9:00 JST' }]);
    expect(
      requestRows('admin.semanticSearchSettings.update', none, { url: 'http://a\\.tei' }, words),
    ).toMatchObject([{ value: 'http://a/.tei' }]);
  });

  it('つなぐ先が同じでも、URL の書き方が変わるなら、変更なしとは言わずに両方を見せる', () => {
    const row = (now: string, next: string) =>
      requestRows(
        'admin.ssoSettings.update',
        { ...none, current: { issuer: now } },
        { issuer: next },
        words,
      )[0];
    expect(row('https://idp.example.com/', 'https://IDP.example.com:443/')).toMatchObject({
      value: 'https://IDP.example.com:443/',
      detail: '現在: https://idp.example.com/',
    });
    expect(row('https://idp.example.com/a', 'https://idp.example.com/a')).toMatchObject({
      detail: '変更なし',
    });
  });

  it('検索の言い換えの組、上限なし、期限なし、なくなるお知らせの終了日時を見分けられる', () => {
    const rows = (
      operation: 'settings' | 'usageRecords' | 'announcement',
      current: object,
      input: object,
    ) =>
      requestRows(
        `admin.${operation}.update`,
        { ...none, current: current as Record<string, unknown> },
        input,
        words,
      ).map(({ value, detail }) => [value, detail]);
    const paraphrases = [
      ['a', 'b'],
      ['c', 'd'],
    ];
    expect(
      rows(
        'settings',
        { searchParaphrases: [], uploadQuotaGib: null },
        { searchParaphrases: paraphrases, uploadQuotaGib: 5 },
      ),
    ).toEqual([
      ['a、b\nc、d', '現在: なし'],
      ['5', '現在: 上限なし'],
    ]);
    expect(rows('usageRecords', { retentionDays: null }, { retentionDays: 90 })).toEqual([
      ['90 日', '現在: 期限なし'],
    ]);
    const now = { message: 'x', expiresAt: '2026-12-31T01:00:00Z' };
    expect(rows('announcement', now, { message: 'x' })).toEqual([
      ['x', '変更なし'],
      ['なし', '現在: 2026/12/31 10:00 JST'],
    ]);
  });

  it('公開と一緒に変える公開範囲を、確かめるだけのいまの公開範囲と見分けられる', () => {
    const rows = requestRows(
      'me.update',
      none,
      {
        params: { id: 'n' },
        body: {
          visibility: 'private',
          publishedRevision: 3,
          audience: { visibility: 'restricted', readers: ['bob', 'carol'] },
          clearOutdated: true,
        },
      },
      words,
    );
    expect(rows.filter(({ label }) => label !== '対象の ID')).toEqual([
      { label: '公開範囲', value: '非公開' },
      { label: '変更後の公開範囲', value: '指定した人だけ' },
      { label: '変更後に指定する人', value: 'bob、carol' },
      { label: '「情報が古い」の知らせを消す', value: 'オン' },
    ]);
  });

  it('公開範囲の変更には、いまの公開範囲と指定した人を添える', () => {
    const rows = requestRows(
      'me.update',
      { ...none, current: { visibility: 'restricted', readers: ['bob'] } },
      { visibility: 'public', readers: [], publishedRevision: 1, confirmSecrets: true },
      words,
    );
    expect(rows).toEqual([
      { label: '公開範囲', value: '公開', detail: '現在: 指定した人だけ' },
      { label: '指定した人', value: 'なし', detail: '現在: bob' },
    ]);
  });

  it('画像と、中身を開いて確かめるノートの場所を渡す', () => {
    const target = [
      { field: 'newAvatar' as const, value: 'a.png', detail: null, image: '/files/a/a.png' },
      { field: 'note' as const, value: '手順', detail: null, page: '/notes/n-1/edit' },
    ];
    expect(
      requestRows('me.update', { target, current: null, diffs: null }, {}, words),
    ).toMatchObject([
      { label: '新しい画像', image: '/files/a/a.png' },
      { label: 'ノート', href: '/notes/n-1/edit' },
    ]);
  });

  it('終わったあとも、追加した人が分かる', () => {
    const input = { id: 'n-1', handle: 'bob', publishedRevision: 1 };
    expect(requestRows('notes.addReader', none, input, words)).toEqual([
      { label: '対象の ID', value: 'n-1' },
      { label: '追加する人', value: 'bob' },
    ]);
  });

  it('対象の名前を読めないときは、ID を見せる', () => {
    expect(requestRows('me.update', none, { params: { id: 'n-1' } }, words)).toEqual([
      { label: '対象の ID', value: 'n-1' },
    ]);
  });
});
