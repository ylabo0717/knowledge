import { differs, oracleProperty, pass } from '@tanstack/oracles';
import {
  lastRead,
  READING_KEY,
  READING_OFF_KEY,
  READING_TTL_MS,
  updatedSinceRead,
} from './reading-marks';

const now = READING_TTL_MS + 10;
const histories = [0, 1, 2, 3].flatMap((read) =>
  [null, 1, 2, 3].flatMap((published) =>
    (
      [
        '同じ端末',
        '他の利用者',
        '別のノート',
        '記録オフ',
        '期限切れ',
        '別の端末',
        '壊れた記録',
        '読取拒否',
        '利用不可',
      ] as const
    ).map((device) => ({ read, published, device })),
  ),
);

oracleProperty({
  id: 'home-reading-update',
  owns: ['lib/reading-marks.ts#updatedSinceRead', 'lib/reading-marks.ts#load'],
  law: {
    statement:
      '読んだ版より新しい公開版だけを、記録が残る本人の端末で知らせる。公開版がなければ端末を調べず、一覧の確認でほかの人の記録を削除しない。',
    authority: 'GitHub #356 R03 と「あとで読み返す」の端末の読み位置',
    limits:
      '未公開と公開3版の組み合わせ、0は壊れた版番号。5秒の閲覧とサーバー側の未読は実画面で検査する。',
  },
  histories,
  label: ({ read, published, device }) => [device, read, published ?? 'なし'].join('・'),
  model: ({ read, published, device }) => ({
    更新:
      device === '同じ端末' &&
      (read === 1 ? published === 2 || published === 3 : read === 2 && published === 3),
    一覧で参照: published !== null && device !== '利用不可',
    一覧で削除: false,
    読み始めて削除: device === '他の利用者',
  }),
  driver: ({ read, published, device }, observe) => {
    const items = new Map<string, string>();
    if (device !== '別の端末')
      items.set(
        READING_KEY,
        device === '壊れた記録'
          ? '{'
          : JSON.stringify({
              userId: device === '他の利用者' ? 'other' : 'u',
              reads: [
                {
                  noteId: device === '別のノート' ? 'other' : 'note',
                  revision: read,
                  at: device === '期限切れ' ? 9 : 10,
                  heading: null,
                },
              ],
            }),
      );
    if (device === '記録オフ') items.set(READING_OFF_KEY, '1');
    let removed = false;
    let accessed = false;
    const storage = {
      getItem: (key: string) => {
        accessed = true;
        if (device === '読取拒否') throw new Error('拒否');
        return items.get(key) ?? null;
      },
      setItem: () => {
        throw new Error('保存しない');
      },
      removeItem: (key: string) => {
        removed = true;
        items.delete(key);
      },
    };
    try {
      const 更新 = updatedSinceRead(
        device === '利用不可' ? null : storage,
        'u',
        'note',
        published,
        now,
      );
      const 一覧で参照 = accessed;
      const 一覧で削除 = removed;
      lastRead(storage, 'u', 'note', now);
      observe('確認', { 更新, 一覧で参照, 一覧で削除, 読み始めて削除: removed });
    } catch (error) {
      observe('確認', { 例外: String(error) });
    }
  },
  check: (_, trace, expected) => differs('確認', '更新と記録', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '別の人の記録で更新を知らせる',
      history: { enumerated: '他の利用者・1・2' },
      law: '更新と記録',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), 更新: true } })),
    },
  ],
});
