import { EditorState } from '@codemirror/state';
import { IMAGE_MAX_BYTES } from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import {
  attachmentFilename,
  attachmentMarkdown,
  carriesFiles,
  carriesText,
  distinctNames,
  filesTarget,
  planFilePaste,
} from './file-paste';
import {
  cancelImageUpload,
  failImageUpload,
  finishImageUpload,
  pendingImages,
  startImageUploads,
} from './pending-images';
import { stateOf, unreadStateOf } from './testing/marked-state';

const file = (name: string, type: string, size = 8) =>
  new File([new Uint8Array(size)], name, { type });

/** 呼ぶたびに k1, k2, … を返す */
const keys = () => {
  let n = 0;
  return () => `k${++n}`;
};

describe('画面に出す名前', () => {
  it('同じ名前が 2,000 個並んでも、1 つの名前につき文を 1 回だけ作る', () => {
    let made = 0;
    const counted = new Proxy(wordsIn('BodyEditor'), {
      apply: (t, self, values) => {
        made++;
        return Reflect.apply(t, self, values);
      },
    });
    const distinct = distinctNames([], counted);
    const names = Array.from({ length: 2000 }, () => distinct('image'));
    expect(new Set(names).size).toBe(2000);
    expect(names.at(-1)).toBe('image（2000 つ目）');
    expect(made).toBe(1999);
  });
});

describe('planFilePaste', () => {
  it('ファイルがなければ null（文字の貼り付けなど、エディターの既定の動きに任せる）', () => {
    expect(planFilePaste([], keys(), 100, [], wordsIn('BodyEditor'))).toBeNull();
  });

  it('画像もそのほかのファイルも、ファイルごとに違う key を付けて送る', () => {
    const a = file('a.png', 'image/png');
    const memo = file('memo.txt', 'text/plain');
    const b = file('b.pdf', 'application/pdf');
    expect(planFilePaste([a, memo, b], keys(), 100, [], wordsIn('BodyEditor'))).toEqual({
      uploads: [
        { file: a, name: 'a.png', key: 'k1' },
        { file: memo, name: 'memo.txt', key: 'k2' },
        { file: b, name: 'b.pdf', key: 'k3' },
      ],
      rejected: [],
    });
  });

  it('空のファイルは名前を示して選び直しを促し、一緒に選んだ資料は送る', () => {
    const empty = file('差し替え.pdf', 'application/pdf', 0);
    const pdf = file('資料.pdf', 'application/pdf', 1);
    expect(planFilePaste([empty, pdf], keys(), 100, [], wordsIn('BodyEditor'))).toEqual({
      uploads: [{ file: pdf, name: '資料.pdf', key: 'k1' }],
      rejected: [
        { reason: 'empty', message: '「差し替え.pdf」は空です。ファイルを選び直してください。' },
      ],
    });
  });

  it(`画像は ${IMAGE_MAX_BYTES} バイト、そのほかは全体設定の上限を超えれば送らず、そのわけを返す`, () => {
    const max = file('max.png', 'image/png', IMAGE_MAX_BYTES);
    const pdf = file('資料.pdf', 'application/pdf', 21 * 1024 * 1024);
    const plan = planFilePaste(
      [
        file('大きい.png', 'image/png', IMAGE_MAX_BYTES + 1),
        max,
        pdf,
        file('大きい.zip', '', 21 * 1024 * 1024 + 1),
      ],
      keys(),
      21,
      [],
      wordsIn('BodyEditor'),
    );
    const why =
      'はサイズが大きすぎます。アップロードできるのは、画像は 20 MB、そのほかのファイルは 21 MB までです。';
    expect(plan).toEqual({
      uploads: [
        { file: max, name: 'max.png', key: 'k1' },
        { file: pdf, name: '資料.pdf', key: 'k2' },
      ],
      rejected: [
        { reason: 'tooLarge', message: `「大きい.png」${why}` },
        { reason: 'tooLarge', message: `「大きい.zip」${why}` },
      ],
    });
  });

  it('すべて大きすぎれば、わけだけを返す（既定の動きにはしない）', () => {
    expect(
      planFilePaste(
        [file('a.png', 'image/png', IMAGE_MAX_BYTES + 1)],
        keys(),
        100,
        [],
        wordsIn('BodyEditor'),
      ),
    ).toEqual({
      uploads: [],
      rejected: [
        {
          reason: 'tooLarge',
          message:
            '「a.png」はサイズが大きすぎます。アップロードできるのは、画像は 20 MB、そのほかのファイルは 100 MB までです。',
        },
      ],
    });
  });
});

describe('carriesText', () => {
  const png = file('セル.png', 'image/png');

  it('文字がなければ偽（画像だけのスクリーンショットなど）', () => {
    expect(carriesText('', [png])).toBe(false);
    expect(carriesText(' \n', [png])).toBe(false);
  });

  it('文字がファイル名だけなら偽（Finder などでファイルをコピーしたとき）', () => {
    const b = file('b.jpg', 'image/jpeg');
    expect(carriesText('セル.png', [png])).toBe(false);
    expect(carriesText('セル.png\r\nb.jpg\n', [png, b])).toBe(false);
  });

  it('ファイル名のほかの文字があれば真（Excel や Word が文字と一緒に絵を入れたとき）', () => {
    expect(carriesText('売上\t120', [png])).toBe(true);
    expect(carriesText('セル.png\n売上', [png])).toBe(true);
  });
});

describe('attachmentMarkdown', () => {
  it('拡張子を除いたファイル名を説明にした、画像の Markdown にする', () => {
    expect(
      attachmentMarkdown({
        filename: 'スクリーンショット 1.png',
        url: '/files/i/x.png',
        contentType: 'image/png',
      }),
    ).toBe('![スクリーンショット 1](/files/i/x.png)');
    expect(
      attachmentMarkdown({ filename: 'v1.2.webp', url: '/files/i/x', contentType: 'image/png' }),
    ).toBe('![v1.2](/files/i/x)');
    expect(
      attachmentMarkdown({ filename: 'README', url: '/files/i/x', contentType: 'image/png' }),
    ).toBe('![README](/files/i/x)');
  });

  it('説明を閉じてしまう [ ] \\ と、表のセルを閉じてしまう | は逃がし、改行は空白にする', () => {
    expect(
      attachmentMarkdown({
        filename: 'a]b[c\\d|\ne.png',
        url: '/files/i/x',
        contentType: 'image/png',
      }),
    ).toBe('![a\\]b\\[c\\\\d\\| e](/files/i/x)');
  });

  it('動画は、ファイル名（拡張子つき）を説明にした、本文の中で再生する書き方にする', () => {
    expect(
      attachmentMarkdown({ filename: '操作.mp4', url: '/files/i/x', contentType: 'video/mp4' }),
    ).toBe('![操作.mp4](/files/i/x)');
  });

  it('画像でなければ、ファイル名（拡張子つき）のリンクにする', () => {
    expect(
      attachmentMarkdown({
        filename: '設計 [案].pdf',
        url: '/files/i/x',
        contentType: 'application/pdf',
      }),
    ).toBe('[設計 \\[案\\].pdf](/files/i/x)');
    expect(
      attachmentMarkdown({ filename: 'a.svg', url: '/files/i/x', contentType: 'text/plain' }),
    ).toBe('[a.svg](/files/i/x)');
  });
});

describe('carriesFiles', () => {
  it('ファイルを運ぶドラッグだけを受ける（文字や本文の中の選択を動かすドラッグは受けない）', () => {
    expect(carriesFiles(['Files'])).toBe(true);
    expect(carriesFiles(['text/plain', 'Files'])).toBe(true);
    expect(carriesFiles(['text/plain', 'text/html'])).toBe(false);
    expect(carriesFiles([])).toBe(false);
  });
});

describe('filesTarget', () => {
  /** «» の選択に入れたあとの、[ファイル] を 2 つ置いた本文 */
  const placed = (input: string) => {
    const state = stateOf(input);
    const { at, to, prefix, separator } = filesTarget(state, state.selection.main);
    return `${state.sliceDoc(0, at)}${prefix}[1]${separator}[2]${state.sliceDoc(to)}`;
  };
  const FILES = '[1]\n[2]';
  const TABLE = '| a | b |\n| --- | --- |\n| 1 | 2 |';
  const BARE = 'a | b\n--- | ---\n1 | 2';
  const QUOTED = '> | a | b |\n> | --- | --- |\n> | 1 | 2 |';
  const LISTED = '- | a | b |\n  | --- | --- |\n  | 1 | 2 |';

  it.each([
    ['一度に', 6, false],
    ['4 件を送り終えてから', 4, false],
    ['4 件の送信中に', 4, true],
  ] as const)('%s追加しても、6 件を選んだ順に改行で区切る', (_, count, pending) => {
    let state = stateOf(
      '«»',
      pendingImages(() => '', wordsIn('BodyEditor')),
    );
    const names = ['1.pdf', '2.csv', '3.txt', '資料 (旧版) [北].pdf', '同名.pdf', '同名.pdf'];
    const links = names.map((filename, i) =>
      attachmentMarkdown({
        filename,
        url: `/files/${i}/file%20%281%29.pdf`,
        contentType: 'application/pdf',
      }),
    );
    const add = (keys: string[]) => {
      const { at, to, prefix, separator } = filesTarget(state, state.selection.main);
      state = state.update(startImageUploads(keys, at, to, 'input', prefix)).state;
      return () => {
        for (const key of keys.toReversed()) {
          const markdown = links[Number(key)] ?? '';
          state = state.update(
            finishImageUpload(state, key, { markdown, url: '', separator }) ?? {},
          ).state;
        }
      };
    };
    const keys = links.map((_, i) => String(i));
    const finish = add(keys.slice(0, count));
    if (!pending) finish();
    if (count < keys.length) add(keys.slice(count))();
    if (pending) finish();
    expect(state.doc.toString()).toBe(links.join('\n'));
  });

  it.each([
    ['前«削除»後', '前削除後', '前', '後'],
    ['«»本文', '本文', '本文\n\n', ''],
    ['«»[旧](/files/old/x.pdf)', '[旧](/files/old/x.pdf)', '[旧](/files/old/x.pdf)\n\n', ''],
  ])(
    '続けて添付しても選択の置き換えと段落の区切りは一度だけ（%s）',
    (input, original, before, after) => {
      for (const order of [
        ['a', 'b'],
        ['b', 'a'],
      ]) {
        let state = stateOf(
          input,
          pendingImages(() => '', wordsIn('BodyEditor')),
        );
        for (const key of ['a', 'b']) {
          const untouched = key === 'a' && state.selection.main.empty;
          const { at, to, prefix } = filesTarget(state, untouched ? null : state.selection.main);
          state = state.update(startImageUploads([key], at, to, 'input', prefix)).state;
        }
        expect(state.doc.toString()).toBe(original);
        for (const key of order) {
          const url = `/files/${key}/x.pdf`;
          state = state.update(
            finishImageUpload(state, key, { markdown: `[${key}](${url})`, url, separator: '\n' }) ??
              {},
          ).state;
        }
        expect(state.doc.toString(), order.join(',')).toBe(
          `${before}[a](/files/a/x.pdf)\n[b](/files/b/x.pdf)${after}`,
        );
      }
    },
  );

  it.each([true, false])(
    '先の添付を取り消しても区切りを残さない（先に失敗したか %s）',
    (failed) => {
      let state = stateOf(
        '前«»後',
        pendingImages(() => '', wordsIn('BodyEditor')),
      );
      for (const key of ['a', 'b']) {
        const { at, to, prefix } = filesTarget(state, state.selection.main);
        state = state.update(startImageUploads([key], at, to, 'input', prefix)).state;
        if (failed && key === 'a')
          state = state.update(failImageUpload(state, key, '失敗') ?? {}).state;
      }
      expect(state.doc.toString()).toBe('前後');
      state = state.update(cancelImageUpload(state, 'a') ?? {}).state;
      const markdown = '[B](/files/b/b.pdf)';
      state = state.update(
        finishImageUpload(state, 'b', { markdown, url: '', separator: '\n' }) ?? {},
      ).state;
      expect(state.doc.toString()).toBe('前[B](/files/b/b.pdf)後');
    },
  );

  it.each([
    ['> [資料](/files/i/x.pdf)«»', '> [資料](/files/i/x.pdf)\n> [B](/files/b/b.pdf)'],
    [
      '| a |\n| - |\n| [資料](/files/i/x.pdf)«» |',
      '| a |\n| - |\n| [資料](/files/i/x.pdf) [B](/files/b/b.pdf) |',
    ],
    ['文[資料](/notes/x)«»後', '文[資料](/notes/x)[B](/files/b/b.pdf)後'],
  ])(
    '添付の直後は引用や表の区切りを使い、普通のリンクの後ろは変えない（%s）',
    (input, expected) => {
      let state = stateOf(
        input,
        pendingImages(() => '', wordsIn('BodyEditor')),
      );
      const { at, to, prefix, separator } = filesTarget(state, state.selection.main);
      state = state.update(startImageUploads(['b'], at, to, 'input', prefix)).state;
      state = state.update(
        finishImageUpload(state, 'b', { markdown: '[B](/files/b/b.pdf)', url: '', separator }) ??
          {},
      ).state;
      expect(state.doc.toString()).toBe(expected);
    },
  );

  it.each([
    ['最後の行の終わり', `${TABLE}«»`, `${TABLE}\n\n${FILES}`],
    ['最後の行の先頭', TABLE.replace('| 1', '«»| 1'), `${TABLE}\n\n${FILES}`],
    ['見出しの行の終わり', TABLE.replace('b |', 'b |«»'), `${TABLE}\n\n${FILES}`],
    ['区切りの行', TABLE.replace('---', '-«»--'), `${TABLE}\n\n${FILES}`],
    ['行の終わり（空行のあとに文）', `${TABLE}«»\n\n後`, `${TABLE}\n\n${FILES}\n\n後`],
    ['行の終わり（すぐ下も表の行になる文）', `${TABLE}«»\n後`, `${TABLE}\n後\n\n${FILES}`],
    [
      '行の終わり（すぐ下がコード）',
      `${TABLE}«»\n~~~\nx\n~~~`,
      `${TABLE}\n\n${FILES}\n~~~\nx\n~~~`,
    ],
    ['すぐ次の空の行', `${TABLE}\n«»`, `${TABLE}\n\n${FILES}`],
    ['すぐ次の空の行（両端に | のない表）', `${BARE}\n«»`, `${BARE}\n\n${FILES}`],
    ['行の終わり（引用の中）', `${QUOTED}«»`, `${QUOTED}\n>\n> [1]\n> [2]`],
    ['すぐ次の空の行（引用の中）', `${QUOTED}\n> «»`, `${QUOTED}\n> \n> [1]\n> [2]`],
    [
      '見出しの行の終わり（リストの中）',
      LISTED.replace('b |', 'b |«»'),
      `${LISTED}\n\n  [1]\n  [2]`,
    ],
  ])('表の%sでは、表の行にならないよう、表の後ろに空行を挟んで入れる', (_, input, expected) => {
    expect(placed(input)).toBe(expected);
  });

  it.each([
    ['空行を挟んだ行', `${TABLE}\n\n«»`],
    ['段落の終わり', '前\n文«»\n後'],
    ['| を使った、表でない段落', '| ただの文 |«»\n後'],
    ['コードの中の表', `~~~\n${TABLE}«»\n~~~`],
    ['選んでいた文字', '前«文»後'],
    ['行の端だけを含む選択', `${TABLE.replace('| 1', '«| 1»')}`],
  ])('%sでは、その場所に 1 行ずつ入れる', (_, input) => {
    expect(placed(input)).toBe(input.replace(/«.*»/, FILES));
  });

  it('引用の中では、引用が割れないよう > を付けて並べる', () => {
    expect(placed('> 前«»\n> 後')).toBe('> 前[1]\n> [2]\n> 後');
  });

  it('表の途中の行を丸ごと選んでいれば、下の行が表から外れないよう、その行に並べて入れる', () => {
    expect(placed('| a |\n| - |\n«| 0 |»\n| 1 |')).toBe('| a |\n| - |\n[1] [2]\n| 1 |');
    expect(placed('> | a |\n> | - |\n> «| 0 |»\n> | 1 |')).toBe(
      '> | a |\n> | - |\n> [1] [2]\n> | 1 |',
    );
  });

  it('行の終わりの改行まで選んでいても（3 回クリック）、次の行につなげない', () => {
    expect(placed('前\n«文\n»## 後')).toBe(`前\n${FILES}\n## 後`);
    expect(placed('| a |\n| - |\n«| 0 |\n»| 1 |')).toBe('| a |\n| - |\n[1] [2]\n| 1 |');
  });

  it.each([
    ['引用の文', '«> 前\n»> 後', '> [1]\n> [2]\n> 後'],
    [
      '引用の中の表の途中の行',
      '> | a |\n> | - |\n«> | 0 |\n»> | 1 |',
      '> | a |\n> | - |\n> [1] [2]\n> | 1 |',
    ],
    [
      'リストの中の表の途中の行',
      '- | a |\n  | - |\n«  | 0 |\n»  | 1 |',
      '- | a |\n  | - |\n  [1] [2]\n  | 1 |',
    ],
    ['引用の中の表の最後の行', '> | a |\n> | - |\n«> | 0 |»', '> | a |\n> | - |\n> \n> [1]\n> [2]'],
  ])('%sを行頭から選んでいても、> や字下げを残して入れる', (_, input, expected) => {
    expect(placed(input)).toBe(expected);
  });

  it('表の最後の行を丸ごと選んでいれば、その行の代わりに、表の後ろに空行を挟んで入れる', () => {
    expect(placed('| a |\n| - |\n| 0 |\n«| 1 |»')).toBe(`| a |\n| - |\n| 0 |\n\n${FILES}`);
  });

  it('長い本文で構文をまだ途中までしか読んでいなくても、末尾の表を見落とさない', () => {
    const state = unreadStateOf(`${TABLE}«»`);
    const end = state.doc.length;
    expect(filesTarget(state, { from: end, to: end })).toMatchObject({ at: end, prefix: '\n\n' });
    const inCell = unreadStateOf('| a |\n| - |\n| 1«» |');
    expect(filesTarget(inCell, inCell.selection.main)).toMatchObject({ separator: ' ' });
    const row = unreadStateOf('| a |\n| - |\n«| 0 |»\n| 1 |');
    expect(filesTarget(row, row.selection.main)).toMatchObject({
      at: row.selection.main.from,
      separator: ' ',
    });
  });

  it('表のセルの中では、行が割れないよう空白で並べて入れる', () => {
    expect(placed('| a |\n| --- |\n| 1«» |')).toBe('| a |\n| --- |\n| 1[1] [2] |');
    expect(placed('a | b\n--- | ---\n1 | «2»')).toBe('a | b\n--- | ---\n1 | [1] [2]');
  });

  it.each([
    ['abc', '\n\n'],
    ['abc\n', '\n'],
    ['abc\n\n', ''],
    ['', ''],
  ])(
    '本文 %j をまだ触っていなければ、末尾に、前の行（表なども）と空行を挟んで入れる',
    (doc, prefix) => {
      const end = doc.length;
      expect(filesTarget(EditorState.create({ doc }), null)).toEqual({
        at: end,
        to: end,
        prefix,
        separator: '\n',
      });
    },
  );
});

it('編集した画像のファイル名は、もとの画像のものを引き継ぐ', () => {
  expect(attachmentFilename(null, '図.drawio.svg')).toBe('図.drawio.svg');
  expect(
    attachmentFilename('/files/01a/%E6%A7%8B%E6%88%90%20(1).drawio.svg', '図.drawio.svg'),
  ).toBe('構成 (1).drawio.svg');
  expect(attachmentFilename('/files/01a/100%.svg', '図.drawio.svg')).toBe('図.drawio.svg');
});
