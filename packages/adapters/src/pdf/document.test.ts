import { readFile } from 'node:fs/promises';
import { READABLE_CONTENT_TYPES } from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { WorkerContentReader } from './pdf.js';

const OOXML = 'application/vnd.openxmlformats-officedocument';
const DOCX = `${OOXML}.wordprocessingml.document`;
const PPTX = `${OOXML}.presentationml.presentation`;

/** 見本のファイル（作り方は samples/make-samples.py） */
const sample = async (name: string) =>
  new Uint8Array(await readFile(new URL(`./samples/${name}`, import.meta.url)));
const utf8 = (text: string) => new TextEncoder().encode(text);

describe('WorkerContentReader の Office ファイル', () => {
  const reader = new WorkerContentReader();

  it('Word は、見出し・段落・リンク・表を Markdown の形にする。結合したセルは 1 度だけ、脚注は付いた段落か表の後ろに書き、ヘッダーは出さない', async () => {
    expect(await reader.read(await sample('manual.docx'), DOCX)).toEqual({
      text: [
        '# 経費精算システム 運用手順書',
        '# 1. 月次締め処理',
        // 途中で書式を変えた文字も、記号を挟まずにつなぐ（続けて探せる）
        '毎月第3営業日の18時までに、ERR_42 [重要]\nを確かめる。',
        '本文の脚注',
        '詳しくは[経費の手引き](https://example.com/manual)',
        '## 1.1 差し戻しの扱い',
        [
          '| 区分 | 上限額 | 承認者 |',
          '| --- | --- | --- |',
          '| 交通費 | 30,000円 | 課長 |',
          '| 宿泊費 | a|b | 部長 （代理） |',
          '| 結合した備考 |',
        ].join('\n'),
        '表の中の脚注',
      ].join('\n\n'),
      pdf: null,
    });
  });

  it('PowerPoint は、図形・まとめた図形・表の中の文字と、発表者ノートを読む。ひな形の文字は出さない', async () => {
    expect((await reader.read(await sample('plan.pptx'), PPTX))?.text).toBe(
      [
        '# 新しい勤怠システムの移行計画',
        '4月に全社へ展開',
        '先行部署は2月から',
        '図の中の文字：旧システムは3月末で停止',
        'まとめた図の中の文字',
        '発表者ノート：情シスの確認が必要',
        '# 費用',
        '| 項目 | 金額 |\n| --- | --- |\n| ライセンス | 120万円 |',
      ].join('\n\n'),
    );
  });

  it('壊れた Office ファイルと、中身が種類と違うファイルは null', async () => {
    const docx = await sample('manual.docx');
    expect(await reader.read(docx.subarray(0, docx.length / 2), DOCX)).toBeNull();
    expect(await reader.read(docx, PPTX)).toBeNull();
  });
});

describe('WorkerContentReader の HTML とテキスト', () => {
  const reader = new WorkerContentReader();
  const html = async (body: string) =>
    (await reader.read(utf8(`<!doctype html><html><body>${body}</body></html>`), 'text/html'))
      ?.text;

  it('HTML は、見える文字だけを Markdown の形にする。スクリプト・スタイル・埋め込んだ画像のデータは出さない', async () => {
    const page = `<!doctype html><html><head><title>障害報告</title><style>.x{color:red}</style>
      <script>const data = 'スクリプトの文字'</script></head><body>
      <h1>決済障害の<em>報告</em></h1>
      <p>証明書の
        期限切れ。<br>詳しくは<a href="https://example.com/a"><b>手順</b>書</a>と<a href="#cause">原因</a></p>
      <img src="data:image/png;base64,AAAA" alt="構成図"><img src="data:image/png;base64,BBBB">
      <script>document.body.append('動的に描いた文字')</script></body></html>`;
    expect((await reader.read(utf8(page), 'text/html'))?.text).toBe(
      [
        '# 決済障害の報告',
        '証明書の 期限切れ。\n詳しくは[手順書](https://example.com/a)と原因',
        '構成図',
      ].join('\n\n'),
    );
  });

  it('HTML のリストは入れ子を字下げし、番号と記号を付ける。コードは囲む', async () => {
    expect(
      await html(
        '<ul><li>一<ul><li>二</li></ul></li></ul><ol><li>電源を切る<p>10 秒待つ</p></li><li>入れる</li></ol><pre># 再起動\nreboot</pre>',
      ),
    ).toBe(
      ['- 一\n  - 二\n1. 電源を切る\n  10 秒待つ\n2. 入れる', '```\n# 再起動\nreboot\n```'].join(
        '\n\n',
      ),
    );
  });

  it('HTML の表は、縦に結合したセルの下の行も列をそろえる。入れ子の表は 1 つのセルの文字にする', async () => {
    expect(
      await html(
        '<table><tr><th>区分</th><th>時刻</th><th>出来事</th></tr><tr><td rowspan="2">午前</td><td>10:05</td><td><table><tr><td>検知</td><td>連絡</td></tr></table></td></tr><tr><td>10:20</td><td>復旧</td></tr></table>',
      ),
    ).toBe(
      [
        '| 区分 | 時刻 | 出来事 |',
        '| --- | --- | --- |',
        '| 午前 | 10:05 | 検知 連絡 |',
        '|  | 10:20 | 復旧 |',
      ].join('\n'),
    );
  });

  it('テキストは、日本語の文字コードを見分けて、そのまま読む', async () => {
    const sjis = Uint8Array.from([0x95, 0x94, 0x8f, 0x90, 0x2c, 0x94, 0x84, 0x8f, 0xe3]);
    expect(await reader.read(sjis, 'text/plain')).toEqual({ text: '部署,売上', pdf: null });
  });

  it('文字の中の NUL（U+0000）は除く（PostgreSQL の text に入らないため）', async () => {
    expect((await reader.read(utf8('x\u0000y'), 'text/plain'))?.text).toBe('xy');
  });
});

describe('WorkerContentReader の種類', () => {
  // 種類ごとに 1 つのテストにする。1 つのテストで順に読むと、スレッドの起動の時間が足し合わさり、機械が混むとテストの時間の上限を超える
  it.each(READABLE_CONTENT_TYPES)(
    '%s は、読む本体を起動でき、壊れた中身を渡しても失敗（reject）にしない',
    async (contentType) => {
      const broken = await new WorkerContentReader().read(utf8('壊れた中身'), contentType);
      // テキストと HTML は、どんな文字でも読める
      if (contentType.startsWith('text/')) expect(broken?.text).toBe('壊れた中身');
      else expect(broken).toBeNull();
    },
  );
});
