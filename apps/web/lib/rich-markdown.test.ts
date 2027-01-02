// @vitest-environment jsdom
import { renderNote } from '@knowledge/markdown';
import { describe, expect, it } from 'vitest';
import { jaBodyWords, jaNoteWords, wordsIn } from '../i18n/testing';
import type { AttachmentDetail, LinkPreview } from './api';
import { fillBodyWords } from './body-words';
import { fillExternalVideos } from './external-video';
import { fillFileCards } from './file-cards';
import { attachmentMarkdown } from './file-paste';
import { fillLinkCards } from './link-cards';
import { addLinkPreviewButtons } from './link-previews';
import { fillMentionNames } from './mention-names';
import { fillNoteCards } from './note-cards';
import { richMarkdown } from './rich-markdown';
import { ARTICLE, copiedFrom, DOCS, WORD } from './testing/clipboard';

const ORIGIN = 'https://knowledge.example';
const NOTE = '0190c3a2-1111-7000-8000-00000000000a';

/** text/plain は、HTML の文字をそのまま運んだものとする */
const plainOf = (html: string) =>
  new DOMParser().parseFromString(html, 'text/html').body.textContent;

const convert = (html: string, text = plainOf(html)) => richMarkdown(html, text, ORIGIN);

function mustConvert(html: string, text?: string): string {
  const rich = convert(html, text);
  if (rich === null) throw new Error('書式つきとして変換しなかった');
  return rich.markdown;
}

/** 公開したときの HTML。どの題・番号・ユーザー名もいるものとして変換し、化けたらリンクになるようにする */
const published = async (markdown: string) =>
  (
    await renderNote(markdown, {
      resolveTitle: () => NOTE,
      resolveNumber: () => NOTE,
      resolveMention: (handle) => `u-${handle}`,
    })
  ).html;

const STRUCTURE =
  'h1,h2,h3,h4,h5,h6,li,a[href],strong,b,em,i,del,s,code,pre,blockquote,th,td,hr,input';
/** 同じ意味の要素。公開の変換は右の名前で出す */
const SAME: Record<string, string> = { b: 'strong', i: 'em', s: 'del' };

/** HTML の構造。意味のある要素の名前と、その中の文字（リンクは行き先も）。URL をそのまま書いた文字の自動のリンクは数えない */
function outline(html: string): string[] {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  for (const part of body.querySelectorAll('.heading-anchor, .code-copy')) part.remove();
  return [...body.querySelectorAll(STRUCTURE)].flatMap((element) => {
    const href = element.getAttribute('href');
    const text = element.textContent.replace(/\s+/g, ' ').trim();
    if (href === text || href === `mailto:${text}`) return [];
    const name = SAME[element.localName] ?? element.localName;
    return [`${name}: ${text}${href === null ? '' : ` → ${href}`}`];
  });
}

/** 塊の間の改行のあるなしを問わずに比べる */
const squeezed = (html: string) => outline(html).map((line) => line.replaceAll(' ', ''));

describe('意味のある構造を Markdown にし、公開すると同じ構造に戻る', () => {
  it.each([
    ['見出しの段', '<h1>題</h1><h3>小さな題</h3>', '# 題\n\n### 小さな題'],
    [
      '強調と取り消し線',
      '<p>a <b>太字</b> <i>斜体</i> <s>取消</s> b</p>',
      'a **太字** *斜体* ~~取消~~ b',
    ],
    [
      'リンク',
      '<p><a href="https://a.example/x" title="題">説明</a>へ</p>',
      '[説明](https://a.example/x)へ',
    ],
    [
      'メール',
      '<p>窓口は<a href="mailto:a@b.example">こちら</a></p>',
      '窓口は[こちら](mailto:a@b.example)',
    ],
    ['コード', '<p><code>a_b</code> と <code>x`y</code></p>', '`a_b` と ``x`y``'],
    ['引用', '<blockquote><p>一</p><p>二</p></blockquote>', '> 一\n>\n> 二'],
    ['リスト', '<ul><li>一<ul><li>二</li></ul></li><li>三</li></ul>', '- 一\n  - 二\n- 三'],
    ['番号のリスト', '<ol start="3"><li>三</li><li>四</li></ol>', '3. 三\n4. 四'],
    [
      'タスク',
      '<ul><li><input type="checkbox" checked> 済</li><li><input type="checkbox"> 未</li></ul>',
      '- [x] 済\n- [ ] 未',
    ],
    [
      '表',
      '<table><tr><th>a</th><th align="right">b|c</th></tr><tr><td><code>x|y</code></td><td><p>1</p><p>2</p></td></tr></table>',
      '| a | b\\|c |\n| --- | ---: |\n| `x\\|y` | 1<br>2 |',
    ],
    [
      'コードブロック',
      '<pre><code class="hljs language-ts">const a = `x`;\n```\n</code></pre>',
      '````ts\nconst a = `x`;\n```\n````',
    ],
    ['区切り線', '<p>前</p><hr><p>後</p>', '前\n\n---\n\n後'],
    ['段落の中の改行', '<p>一<br>二<b>三<br></b></p>', '一\n二**三**'],
    ['改行 2 つで空けた行', '<p>一<br><br><b>二</b></p>', '一\n\n**二**'],
  ])('%s', async (_, html, markdown) => {
    expect(mustConvert(html)).toBe(markdown);
    expect(squeezed(await published(markdown))).toEqual(squeezed(html));
  });

  it('見出しのない表は、1 行目を見出しにする', () => {
    expect(
      mustConvert('<table><tr><td>a</td><td>b</td></tr><tr><td>1</td><td>2</td></tr></table>'),
    ).toBe('| a | b |\n| --- | --- |\n| 1 | 2 |');
  });

  it('見出しの中で分かれた行は、1 行にしか書けないので空白で区切る', () => {
    expect(mustConvert('<h2>題<br>副題</h2>')).toBe('## 題 副題');
    expect(mustConvert('<h2><div>第 1 章</div><div>準備</div></h2>')).toBe('## 第 1 章 準備');
    expect(mustConvert('<h2><pre>朝番\n夕番</pre></h2>')).toBe('## 朝番 夕番');
  });

  it('表のセルの中で分かれた行は <br> で分け、行ごとの書式とコードを保つ', async () => {
    const markdown = mustConvert(
      '<table><tr><th>担当</th><th>手順</th></tr><tr><td><p><b>山田。</b></p><p>佐藤</p></td><td><ul><li><code>npm ci<br>npm test</code></li><li><a href="https://a.example/x">https://a.example/x</a></li><li>$5</li><li>6$</li></ul></td></tr></table>',
    );
    expect(markdown).toBe(
      '| 担当 | 手順 |\n| --- | --- |\n| **山田。**<br>佐藤 | `npm ci`<br>`npm test`<br>https://a.example/x<br>\\$5<br>6$ |',
    );
    const { body } = new DOMParser().parseFromString(await published(markdown), 'text/html');
    const [people, steps] = body.querySelectorAll('td');
    expect(people?.innerHTML).toMatch(/^<strong>山田。<\/strong><br>\s*佐藤$/);
    expect(steps?.querySelectorAll('br')).toHaveLength(4);
    expect(steps?.textContent).toBe('npm ci\nnpm test\nhttps://a.example/x\n$5\n6$');

    const file = '/files/0190c3a2-1111-7000-8000-00000000000b/a.png';
    expect(
      mustConvert(
        `<table><tr><td>a</td><td>b</td></tr><tr><td><p>図</p><p><img src="${ORIGIN}${file}" alt="構成"></p></td><td><p>次へ</p><p><a href="https://a.example/x">手順書</a></p></td></tr></table>`,
      ),
    ).toContain(`| 図<br>![構成](${file}) | 次へ<br>[手順書](https://a.example/x) |`);
  });

  it('段落をまとめて囲む書式は、段落をつなげずに、段落ごとに付け直す', () => {
    expect(mustConvert('<b><div>山田</div><div>佐藤</div></b><div>鈴木</div>')).toBe(
      '**山田**\n\n**佐藤**\n\n鈴木',
    );
    expect(
      mustConvert('<b><i><b><p>一</p></b><ul><li>二<s>三</s></li></ul><pre>a\nb</pre></i></b>'),
    ).toBe('***一***\n\n- ***二~~三~~***\n\n```\na\nb\n```');
    expect(
      mustConvert(
        '<h2>題</h2><b><p>式 <span class="katex"><math data-source="x^2"></math></span> です</p></b>',
      ),
    ).toBe('## 題\n\n**式 $x^2$ です**');
    // コードは文字だけが読まれるので、外側に付ける
    expect(
      mustConvert(
        '<s><p>前 <code>a<span>b</span></code> 後</p><p><kbd><kbd>Ctrl</kbd>+<kbd>C</kbd></kbd></p></s>',
      ),
    ).toBe('~~前 `ab` 後~~\n\n~~`Ctrl+C`~~');
    expect(
      mustConvert(
        '<table><caption><p>勤務</p><p>12 月</p></caption><tr><td>a</td><td>b</td></tr><tr><td>1</td><td>2</td></tr></table>',
      ),
    ).toBe('勤務\n12 月\n\n| a | b |\n| --- | --- |\n| 1 | 2 |');
  });

  it('割り付けに使った表（表か見出しを含む・1 行か 1 列だけ）は、表にせず中身だけを並べる', () => {
    const layout =
      '<table><tr><td><h2>題</h2><table><tr><td>一</td></tr><tr><td>二</td></tr></table></td></tr></table>';
    expect(mustConvert(layout)).toBe('## 題\n\n一\n\n二');
  });

  it('見出しと段落を包むリンクは、中の文字ごとのリンクに分ける', () => {
    expect(mustConvert('<a href="https://a.example/"><h3>題</h3><p>説明</p></a>')).toBe(
      '### [題](https://a.example/)\n\n[説明](https://a.example/)',
    );
  });
});

describe('強調の記号は、日本語の文の中でも効く場所に置く', () => {
  it.each([
    [
      'リンクで始まる太字',
      '必ず<b><a href="https://a.example/x">手順書</a>を読む</b>こと',
      '必ず[**手順書**](https://a.example/x)**を読む**こと',
    ],
    [
      'コードで始まる太字は、コードだけ太字を外す',
      '必ず<b><code>ls</code> を使う</b>こと',
      '必ず`ls` **を使う**こと',
    ],
    ['句点で終わる太字', '<b>重要。</b>です', '**重要**。です'],
    ['かぎ括弧で囲んだ太字', 'これは<b>「見出し」</b>を読む', 'これは「**見出し**」を読む'],
    ['半角の文字に続く、絵文字で始まる太字', 'OK<b>👍完了</b>です', 'OK👍**完了**です'],
    ['絵文字で終わる太字に続く半角の文字', 'は<b>完了👍</b>OK', 'は**完了**👍OK'],
    ['前後の空白', 'a<b> 余白 </b>b', 'a **余白** b'],
    ['記号だけの太字', '完了<b>。</b>次', '完了。次'],
    [
      'リンクだけの太字',
      '詳細は<b><a href="https://a.example/x">手順</a></b>を',
      '詳細は[**手順**](https://a.example/x)を',
    ],
    [
      '文字に続くコードだけの太字は、コードだけを残す',
      '古い版では<b><code>npm ci</code></b>が',
      '古い版では`npm ci`が',
    ],
    ['前後が空いたコードだけの太字', '次は <b><code>npm ci</code></b> だ', '次は **`npm ci`** だ'],
    ['隣り合う太字', '<b>a</b><b>b</b>', '**ab**'],
    [
      '太字かつ斜体の隣の斜体',
      'これは<b><i>とても</i></b><i>大事</i>だ',
      'これは***とても**大事*だ',
    ],
    ['隣り合うコード', '<code>a</code><code>b</code>', '`ab`'],
    ['重ねた太字と斜体', 'a <b><i><strong><em>b</em></strong></i></b> c', 'a ***b*** c'],
    ['句読点で終わる太字の隣の斜体', '<b>注意：</b><i>必ず</i>読む', '**注意**：*必ず*読む'],
    [
      '取り消し線だけの太字は、文字のすぐ隣では取り消し線だけを残す',
      '旧<b><s>版</s></b>は',
      '旧~~版~~は',
    ],
    [
      '太字の初めの斜体',
      'は<b><i>太</i>字</b>の<b>字<i>斜</i></b>で',
      'は***太*字**の**字*斜***で',
    ],
  ])('%s', async (_, html, markdown) => {
    const paragraph = `<h2>題</h2><p>${html}</p>`;
    expect(mustConvert(paragraph)).toBe(`## 題\n\n${markdown}`);
    // 文字参照（&#x…;）で逃がした読みにくい Markdown にしない
    expect(markdown).not.toContain('&#');
    const text = new DOMParser().parseFromString(await published(markdown), 'text/html').body;
    expect(text.textContent.trim()).toBe(plainOf(html));
  });
});

describe('記法に見える文字を、公開しても文字のままにする', () => {
  it.each([
    '# 見出しでない',
    '#タグ と PR #12 と C#4',
    '- 箇条書きでない',
    '+ 箇条書きでない',
    '1. 番号でない',
    '2) 番号でない',
    '> 引用でない',
    '---',
    '===',
    '***',
    '- - -',
    '~~~',
    '```',
    '| a | b |',
    '| --- | --- |',
    ':::message',
    ':::',
    '[ ] タスクでない',
    '*斜体でない* と **太字でない** と _斜体でない_ と __init__',
    '👍_斜体でない_ と _斜体でない_👍',
    '~取り消しでない~ と ~~取り消しでない~~',
    '`コードでない`',
    '$x$ と $$y$$ と $5 と $10',
    '[[題]] と [文字](https://a.example/) と ![図](https://a.example/a.png)',
    '[[第1回 [社内] 勉強会]] と [[__init__ の説明]]',
    '[注]: https://a.example/',
    '<script>alert(1)</script> と <b> と <!-- x -->',
    '&amp; と &copy; と AT&T',
    '@sato と @types/node と a@example.com',
    'C:\\Users\\sato と \\\\server\\share と \\*',
    '終わりの \\',
    '| 値 |:-|-:|',
  ])('%s', async (literal) => {
    const html = document.createElement('div');
    html.innerHTML = '<h2>題</h2><p></p>';
    html.querySelector('p')?.append(literal);
    const markdown = mustConvert(html.innerHTML);
    const { body } = new DOMParser().parseFromString(await published(markdown), 'text/html');
    expect(body.children).toHaveLength(2);
    const paragraph = body.lastElementChild;
    expect(paragraph?.localName).toBe('p');
    expect(paragraph?.textContent).toBe(literal);
    expect(outline(paragraph?.innerHTML ?? '')).toEqual([]);
  });

  it.each([
    'snake_case_name と 2 * 3 * 4 と R&D と [注意] と #タグ',
    '$5 と $10、10~20 件、a@example.com、C:\\Users\\sato',
    'https://a.example/_a_/b*c?x=1&y=2 を見る',
    'Https://a.example/_a_/b*c を見る',
    '10:00~12:00、13:00~17:00 と ~a~ と 1~~2',
  ])('記法にならない文字は逃がさない: %s', (literal) => {
    const html = document.createElement('div');
    html.innerHTML = '<h2>題</h2><p></p>';
    html.querySelector('p')?.append(literal);
    expect(mustConvert(html.innerHTML)).toBe(`## 題\n\n${literal}`);
  });

  it('取り消し線があっても、離れた 1 つの ~ は逃がさず、隣の ~ だけを逃がす', async () => {
    const markdown = mustConvert('<p>10~20 と <s>~旧~</s> と 30~40</p>');
    expect(markdown).toBe('10~20 と ~~\\~旧\\~~~ と 30~40');
    expect(outline(await published(markdown))).toEqual(['del: ~旧~']);
  });

  it('$ を含む TeX は、数式を途中で終わらせず、コードにする', () => {
    const math = (tex: string) => `<p><b>式</b> <math data-source="${tex}">x</math></p>`;
    expect(mustConvert(math('x$ @yamada [[設計]] $y'))).toBe('**式** `x$ @yamada [[設計]] $y`');
    expect(mustConvert(math('x^2'))).toBe('**式** $x^2$');
  });

  it('数式のすぐ後ろに数字か数式が続いても、どちらも数式として公開する', async () => {
    const math = (tex: string) => `<math data-source="${tex}">x</math>`;
    const markdown = mustConvert(
      `<p><b>式</b> ${math('a')}2 と ${math('b')}${math('c')}である</p>`,
    );
    expect(markdown).toBe('**式** $a$ 2 と $b$ $c$である');
    expect((await published(markdown)).match(/<math/g)).toHaveLength(3);
    expect(mustConvert(`<p>${math('a')}<code>b</code></p><p>${math('c')}</p>`)).toBe(
      '$a$ `b`\n\n$c$',
    );
  });

  it('数式の $ で終わる文か、文字の $ やコードで終わる文かを見分ける', () => {
    const ends = (html: string, text = '') =>
      richMarkdown(`<p><b>式</b> ${html}</p>`, text, 'https://knowledge.example')?.endsInMath;
    expect(ends('<math data-source="x">x</math>')).toBe(true);
    expect(ends('US$<math data-source="n">n</math>')).toBe(true);
    expect(ends('C:\\<math data-source="x">x</math>')).toBe(true);
    expect(ends('US$')).toBe(false);
    expect(ends('<math data-source="a$b">x</math>')).toBe(false);
    expect(ends('<math data-source="x">x</math> ', '式 x ')).toBe(false);
  });

  it('リンクの行き先の &lt; を、文字参照として読ませない', async () => {
    const markdown = mustConvert('<p><a href="https://a.example/?a=1&amp;lt;x&amp;b=2">先</a></p>');
    expect(markdown).toBe('[先](https://a.example/?a=1&amp;lt;x&b=2)');
    expect(await published(markdown)).toContain('href="https://a.example/?a=1&#x26;lt;x&#x26;b=2"');
  });

  it('書式をまたぐ $ と、コードの中の $ も数式にしない', async () => {
    const html =
      '<h2>題</h2><p><b>$</b>100 から <b>$</b>200。$5で、<code>$HOME</code>を<a href="https://a.example/$x">見る</a></p>';
    const { body } = new DOMParser().parseFromString(
      await published(mustConvert(html)),
      'text/html',
    );
    expect(body.querySelector('p')?.textContent).toBe('$100 から $200。$5で、$HOMEを見る');
  });

  it('太字の中の URL のあとの文字まで URL にしない', async () => {
    const markdown = mustConvert('<p><b>詳細 https://a.example/x </b>を見る</p>');
    expect(outline(await published(markdown))).toEqual(['strong: 詳細 https://a.example/x']);
  });

  it('改行のあとの行と、書式をまたぐ記号も文字のまま', async () => {
    const html =
      '<h2>題</h2><p>一<br># 二<br>- 三</p><p><b>$</b>100 から <b>$</b>200 と ~a <b>b~</b></p><p>すごい!<a href="https://a.example/x">例</a></p>';
    const { body } = new DOMParser().parseFromString(
      await published(mustConvert(html)),
      'text/html',
    );
    expect([...body.querySelectorAll('p')].map((p) => p.textContent)).toEqual([
      '一\n# 二\n- 三',
      '$100 から $200 と ~a b~',
      'すごい!例',
    ]);
    expect(body.querySelector('img, del, li, .katex')).toBeNull();
  });
});

describe('実際のソフトからのコピー', () => {
  it('Web の記事', async () => {
    const markdown = mustConvert(ARTICLE.html, ARTICLE.text);
    expect(markdown).toBe(`## 環境を整える

まず [Node.js](https://nodejs.example/ja) を入れます。**注意**：古い版では\`npm ci\` が動きません。

- 設定は \`config_file_path\` に書く
  - 既定は \`~/.app/config\`
- *あとから*変えられる

1. 取得する
2. 起動する

\`\`\`bash
# 取得して起動する
git clone https://git.example/app.git
cd app && npm start
\`\`\`

> 動いているものには触るな

| 項目 | 値 |
| --- | --- |
| port | 3000 |
| a\\|b | 1<br>2 |

[処理の流れ](https://tech.example/img/flow.png)

図 1

以前の~~手順書~~は使わない。`);
    expect(outline(await published(markdown))).toEqual([
      'h2: 環境を整える',
      'a: Node.js → https://nodejs.example/ja',
      'strong: 注意',
      'code: npm ci',
      'li: 設定は config_file_path に書く 既定は ~/.app/config',
      'code: config_file_path',
      'li: 既定は ~/.app/config',
      'code: ~/.app/config',
      'li: あとから変えられる',
      'em: あとから',
      'li: 取得する',
      'li: 起動する',
      'pre: # 取得して起動する git clone https://git.example/app.git cd app && npm start',
      'code: # 取得して起動する git clone https://git.example/app.git cd app && npm start',
      'blockquote: 動いているものには触るな',
      'th: 項目',
      'th: 値',
      'td: port',
      'td: 3000',
      'td: a|b',
      'td: 1 2',
      'a: 処理の流れ → https://tech.example/img/flow.png',
      'del: 手順書',
    ]);
  });

  it('Word。箇条書きと番号の段落をリストにし、行の折り返しの改行と手元の画像を落とす', async () => {
    const markdown = mustConvert(WORD.html, WORD.text);
    expect(markdown).toBe(`# 障害の振り返り

原因は**設定の漏れ**。影響は次のとおりで、復旧までにおよそ2時間かかった。

## 影響した機能

- 検索
  - 全文検索
- 通知

対応の順番

1. 切り戻す
2. [手順書](https://wiki.example/runbook)を直す

| **担当** | **期限** |
| --- | --- |
| 山田 | 12/24 |

~~旧版~~`);
    expect(outline(await published(markdown))).toEqual([
      'h1: 障害の振り返り',
      'strong: 設定の漏れ',
      'h2: 影響した機能',
      'li: 検索 全文検索',
      'li: 全文検索',
      'li: 通知',
      'li: 切り戻す',
      'li: 手順書を直す',
      'a: 手順書 → https://wiki.example/runbook',
      'th: 担当',
      'strong: 担当',
      'th: 期限',
      'strong: 期限',
      'td: 山田',
      'td: 12/24',
      'del: 旧版',
    ]);
  });

  it('Google ドキュメント。全体を包む b は太字にせず、span のスタイルの太字・斜体・取り消し線を残す', async () => {
    const markdown = mustConvert(DOCS.html, DOCS.text);
    expect(markdown).toBe(`## 会議のメモ

決めたことは「**二段階で出す**」です。*仮の案*と~~一括の案~~は捨てた。

- 準備
  - [計画書](https://docs.example/plan)を読む
- 周知`);
    expect(outline(await published(markdown))).toEqual([
      'h2: 会議のメモ',
      'strong: 二段階で出す',
      'em: 仮の案',
      'del: 一括の案',
      'li: 準備 計画書を読む',
      'li: 計画書を読む',
      'a: 計画書 → https://docs.example/plan',
      'li: 周知',
    ]);
  });
});

describe('このサービスの読む画面からのコピー', () => {
  const PDF = '0190c3a2-1111-7000-8000-00000000000b';
  const pdf: AttachmentDetail = {
    id: PDF,
    filename: '見積もり (案).pdf',
    contentType: 'application/pdf',
    size: 1536,
    url: `/files/${PDF}/x.pdf`,
    dimensions: null,
    content: {
      status: 'read',
      hasText: true,
      truncated: false,
      pdf: {
        pageCount: 12,
        coverUrl: `/files/${PDF}/x.pdf?variant=cover`,
        coverWidth: 480,
        coverHeight: 679,
      },
    },
    preview: null,
  };
  const note = {
    id: NOTE,
    title: '検索の設計',
    author: { displayName: '山田 花子', disabled: false },
    updatedAt: '2026-12-14T01:00:00.000Z',
    visibility: 'public' as const,
    status: 'normal' as const,
  };
  const HTML = '0190c3a2-1111-7000-8000-00000000000c';
  const html: AttachmentDetail = {
    ...pdf,
    id: HTML,
    filename: 'report.html',
    contentType: 'text/html',
    content: null,
  };
  /** 読む画面の本文。画面が足すもの（コピーのボタン・見出しの鎖・ノートとファイルのカード・「概要」のボタン）も入れる */
  async function shown(markdown: string): Promise<string> {
    const words = fillBodyWords(await published(markdown), wordsIn('BodyWords'), 'ja');
    const carded = fillFileCards(
      fillLinkCards(fillNoteCards(words, new Map([[NOTE, note]]), jaNoteWords), [
        { url: 'https://a.example.com/?a=1&b=2', title: '題', description: null, image: null },
      ]),
      new Map([
        [PDF, pdf],
        [HTML, html],
      ]),
      wordsIn('BodyCards'),
      'ja',
    );
    const videos = fillExternalVideos(carded, wordsIn('BodyCards'), 'ja');
    return addLinkPreviewButtons(videos, [note as LinkPreview], wordsIn('BodyCards'), 'ja');
  }

  it.each([
    '_memo_<v2>',
    'memo<br>',
    'memo<!--x-->',
    '案[北]_(1)<!--x-->',
    '_draft_.pdf',
    '__init__.py',
    '~~旧~~.pdf',
    '_draft_[北].pdf',
    '_draft_[北] "案".pdf',
  ])('ファイル名 %s の記号は別名と見なさず、コピーしても名前が変わらない', async (filename) => {
    const url = `/files/${PDF}/${encodeURIComponent(filename)}`;
    const file = { ...pdf, filename, url };
    const source = await published(attachmentMarkdown(file));
    const html = fillFileCards(source, new Map([[PDF, file]]), wordsIn('BodyCards'), 'ja');
    expect(html).not.toContain('file-card-label');
    const copy = mustConvert(copiedFrom(html, ORIGIN));
    expect(await published(copy)).toBe(source);
    expect(copy.replaceAll('\\', '')).toContain(`[${filename}]`);
  });

  it.each([
    ['見出しの鎖', '## 手順\n\n### 準備\n\n本文'],
    ['コピーのボタンの付いたコードブロック', '```ts\nconst a = 1;\n```\n\n本文'],
    ['ファイル名の付いたコードブロック', '```ts:src/app.ts\nconst a = 1;\n```\n\n本文'],
    ['図', '```mermaid\ngraph TD\n  A --> B\n```'],
    ['数式', '面積は $\\pi r^2$ で求める。\n\n```math\n\\frac{a}{b}\n```'],
    ['ノートのカード', `## 参考\n\n${ORIGIN}/notes/${NOTE}`],
    [
      'ファイルのカード',
      `[見積もり (案).pdf](/files/${PDF}/%E8%A6%8B%E7%A9%8D%E3%82%82%E3%82%8A%20(%E6%A1%88).pdf)`,
    ],
    [
      '別名のあるファイルのカード',
      `[費用](/files/${PDF}/%E8%A6%8B%E7%A9%8D%E3%82%82%E3%82%8A%20(%E6%A1%88).pdf)`,
    ],
    [
      '別名でめくる資料',
      `前\n\n![青版](/files/${PDF}/%E8%A6%8B%E7%A9%8D%E3%82%82%E3%82%8A%20\\(%E6%A1%88\\).pdf)\n\n後`,
    ],
    ['YouTube の動画', '## 手順\n\nhttps://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30\n\n後'],
    [
      'SharePoint の動画',
      '## 手順\n\nhttps://contoso.sharepoint.com/sites/Team/_layouts/15/embed.aspx?UniqueId=c47b25e8-1111-4000-8000-00000000abcd',
    ],
    [
      'SharePoint の動画のページ',
      '## 手順\n\nhttps://contoso.sharepoint.com/sites/Team/_layouts/15/stream.aspx?id=%2Fsites%2FTeam%2FShared%20Documents%2Fa.mp4',
    ],
    [
      '続けた動画',
      '## 手順\n\nhttps://www.youtube.com/watch?v=dQw4w9WgXcQ\n\nhttps://www.youtube.com/watch?v=aaaaaaaaaaa',
    ],
    [
      '続けたノートのカード',
      `## 手順\n\nhttps://knowledge.example/notes/${NOTE}\n\nhttps://knowledge.example/notes/${NOTE}`,
    ],
    [
      '続けたファイルのカード',
      `## 資料\n\n[会計](/files/${HTML}/report.html)\n\n[会計](/files/${HTML}/report.html)`,
    ],
    ['外のサイトのリンク', '## 参考\n\nhttps://a.example.com/?a=1&b=2#c\n\n後'],
    ['別名の HTML', `[会計](/files/${HTML}/report.html)`],
    ['埋め込んだ別名の HTML', `![会計](/files/${HTML}/report.html)`],
    [
      '本文の中でめくる資料',
      `前\n\n![見積もり (案).pdf](/files/${PDF}/%E8%A6%8B%E7%A9%8D%E3%82%82%E3%82%8A%20\\(%E6%A1%88\\).pdf)\n\n後`,
    ],
    ['本文の中に表示する HTML', `[report.html](/files/${HTML}/report.html)`],
    ['画像の書き方で書いた、本文の中に表示する HTML', `![report.html](/files/${HTML}/report.html)`],
    ['行内の添付', `参照 [別名](/files/${PDF}/sample.pdf)`],
    ['本文の画像', `![構成図](/files/${PDF}/a.png)`],
    ['「概要」のボタンの付いたリンク', `[検索の設計](/notes/${NOTE}#前提) と **太字**`],
    ['改行・リスト・表', '一\n**二**\n\n- 三\n  1. 四\n\n| a | b |\n| :---: | --- |\n| 1 | 2 |'],
  ])('%sは、元の Markdown に戻る', async (_, markdown) => {
    const html = copiedFrom(await shown(markdown), ORIGIN);
    const rich = convert(html);
    expect(decodeURI(rich?.markdown ?? '')).toBe(decodeURI(markdown));
  });

  it.each(['手順.mp4', '手順 (1) "案" [北]_v2_*.mp4', 'A &amp; B \\ <b>.mp4', "l'eau"])(
    '名前が %s の動画は、コピーして公開しても名前が変わらない',
    async (name) => {
      const code = `<iframe src="https://contoso.sharepoint.com/_layouts/15/embed.aspx?UniqueId=c47b25e8-1111-4000-8000-00000000abcd" title="${name.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></iframe>`;
      const source = await published(`前\n\n${code}\n\n後`);
      const page = new DOMParser().parseFromString(source, 'text/html');
      expect(page.querySelector('.external-video-slot')?.textContent).toBe(name);
      const copy = mustConvert(
        copiedFrom(fillExternalVideos(source, wordsIn('BodyCards'), 'ja'), ORIGIN),
      );
      expect(await published(copy)).toBe(source);
    },
  );

  it('動画の名前の改行は空白にし、名前の後半が本文にならない', async () => {
    const url = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
    const source = await published(
      '<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" title="手順&#10;&#10;@sato 確認"></iframe>',
    );
    expect(source).toBe(`<p class="external-video-slot"><a href="${url}">手順 @sato 確認</a></p>`);
    const filled = fillExternalVideos(source, wordsIn('BodyCards'), 'ja');
    const broken = filled.replace('手順 @sato', '手順\n\n@sato');
    for (const html of [filled, broken]) {
      expect(await published(mustConvert(copiedFrom(html, ORIGIN)))).toBe(source);
    }
  });

  it('動画の名前の途中で選び終えても、選んだ文字を残す', () => {
    const html =
      '<h2>手順</h2><div class="file-embed external-video"><p class="embed-meta"><span class="embed-name">手順の動</span></p></div>';
    expect(mustConvert(html)).toBe('## 手順\n\n手順の動');
  });

  it('[[題]]・#番号・@ユーザー名は、同じ行き先へのふつうのリンクになる', async () => {
    const html = copiedFrom(await shown('[[検索の設計]] と #12 と @sato'), ORIGIN);
    expect(mustConvert(html)).toBe(
      `[検索の設計](/notes/${NOTE}) と [#12](/notes/${NOTE}) と [@sato](${ORIGIN}/users/sato)`,
    );
  });

  it('読む画面が @ユーザー名 に添えた表示名は、写した先に残さない', async () => {
    const sato = { handle: 'sato', displayName: '佐藤 健', disabled: false };
    const { cards, note } = jaBodyWords;
    const named = fillMentionNames(await shown('@sato へ'), new Map([['sato', sato]]), cards, note);
    expect(named).toContain('（佐藤 健）');
    expect(mustConvert(copiedFrom(named, ORIGIN))).toBe(`[@sato](${ORIGIN}/users/sato) へ`);
  });
});

describe('リンクと画像', () => {
  it('http(s) と mailto のほかのリンクは文字だけにする', () => {
    expect(
      mustConvert(
        '<h2>題</h2><p><a href="javascript:alert(1)">a</a> <a href="java&#10;script:alert(1)">b</a> <a href="data:text/html,x">c</a> <a href="file:///C:/x">d</a> <a href="/x">e</a> <a href="#x">f</a> <a>g</a></p>',
      ),
    ).toBe('## 題\n\na b c d e f g');
  });

  it('URL をそのまま書いたリンクは、URL のまま入れる。文字が続くときは < > で囲む', async () => {
    const link = '<a href="https://a.example/x">https://a.example/x</a>';
    expect(mustConvert(`<h2>題</h2><p>${link}</p><p>${link}を見る</p>`)).toBe(
      '## 題\n\nhttps://a.example/x\n\n<https://a.example/x>を見る',
    );
  });

  it('日本語を含む URL をそのまま書いたリンクは、公開の変換が途中で終わらせないよう < > で囲む', async () => {
    const url = 'https://a.example/設計';
    const markdown = mustConvert(`<h2>題</h2><p><a href="${url}">${url}</a></p>`);
    expect(markdown).toBe(`## 題\n\n<${url}>`);
    expect(await published(markdown)).toContain(`<a href="${encodeURI(url)}">${url}</a>`);
  });

  it.each(['www.a.example/a<br>c', 'www.a.example/<!--b-->c', 'https://a.example/a<br>c'])(
    'リンクの文字に書いた < は、タグと読まれずに同じ文字で公開する: %s',
    async (url) => {
      const link = document.createElement('a');
      link.setAttribute('href', url.startsWith('www.') ? `http://${url}` : url);
      link.textContent = url;
      const html = await published(mustConvert(`<p><b>参考</b> ${link.outerHTML}</p>`));
      const { body } = new DOMParser().parseFromString(html, 'text/html');
      expect(body.querySelector('a')?.textContent).toBe(url);
      expect(body.querySelector('br')).toBeNull();
    },
  );

  it('文字のまま書いた URL は、すぐ後ろの日本語の手前までを URL にする', () => {
    expect(mustConvert('<h2>題</h2><p>詳細は<b>https://a.example/x…を</b>見る</p>')).toBe(
      '## 題\n\n詳細は<https://a.example/x>**…を**見る',
    );
  });

  it.each([
    ['www.example.com/a_b を見る', 'www.example.com/a_b を見る'],
    ['www.example.com/aを見る', 'www.example.com/aを見る'],
    [
      'www.example.com/_next/a です',
      '[www.example.com/\\_next/a](http://www.example.com/_next/a) です',
    ],
    ['www.example.com/a_b_ です', '[www.example.com/a_b](http://www.example.com/a_b)\\_ です'],
    ['(www.example.com/a)', '([www.example.com/a](http://www.example.com/a))'],
    ['https://a.example/?x[]=1&y=2 です', 'https://a.example/?x[]=1&y=2 です'],
    ['[注 https://a.example/_a_/b ]', '\\[注 https://a.example/_a_/b ]'],
    // 終わりの 2 つの語に _ のあるドメインは、自動のリンクにならない
    ['https://my_host/_a_/b です', '<https://my_host/_a_/b> です'],
    // URL に書けない文字の手前までを URL にする
    ['https://a.example/x>yです', '<https://a.example/x>>yです'],
  ])(
    '文字のまま書いた URL は、中に記号があっても同じ文字で公開する: %s',
    async (text, expected) => {
      const html = document.createElement('p');
      html.textContent = text;
      const markdown = mustConvert(`<h2>題</h2>${html.outerHTML}`);
      expect(markdown).toBe(`## 題\n\n${expected}`);
      const { body } = new DOMParser().parseFromString(await published(markdown), 'text/html');
      expect(body.querySelector('p')?.textContent).toBe(text);
      expect(body.querySelectorAll('p a')).toHaveLength(1);
      expect(body.querySelector('p')?.innerHTML).not.toContain('%5C');
    },
  );

  it('外の画像は、表示できないので説明を文字にしたリンクにする。説明がないもの・data: と file: は落とす', () => {
    expect(
      mustConvert(
        '<h2>題</h2><p>図は<img src="https://a.example/a.png" alt="構成 [1]"><img src="https://a.example/b.png"><img src="data:image/png;base64,AAAA" alt="x"><img src="file:///C:/a.png" alt="y">です</p>',
      ),
    ).toBe('## 題\n\n図は[構成 \\[1\\]](https://a.example/a.png)です');
    expect(
      mustConvert(
        '<p><a href="https://a.example/x"><img src="https://a.example/a.png" alt="図"></a></p>',
      ),
    ).toBe('[図](https://a.example/x)');
  });

  it('このサービスのファイルとノートは、オリジンを除いた形で残す。ほかのオリジンの同じパスは変えない', () => {
    const file = '/files/0190c3a2-1111-7000-8000-00000000000b/%E5%9B%B3.png';
    expect(
      mustConvert(
        `<p><img src="${ORIGIN}${file}" alt="図"> <a href="${ORIGIN}${file}">元</a> <a href="${ORIGIN}/notes/${NOTE}#前提">前提</a> <a href="https://other.example/notes/${NOTE}">外</a> <a href="${ORIGIN}/users/sato">佐藤</a></p>`,
        '元 前提 外 佐藤',
      ),
    ).toBe(
      `![図](${file}) [元](${file}) [前提](/notes/${NOTE}#%E5%89%8D%E6%8F%90) [外](https://other.example/notes/${NOTE}) [佐藤](${ORIGIN}/users/sato)`,
    );
  });

  it('対になった括弧の URL はそのまま、対になっていない括弧は逃がす', async () => {
    const markdown = mustConvert(
      '<p><a href="https://a.example/a_(b)">一</a> <a href="https://a.example/a)b">二</a></p>',
    );
    expect(markdown).toBe('[一](https://a.example/a_(b)) [二](https://a.example/a\\)b)');
    expect(outline(await published(markdown))).toEqual([
      'a: 一 → https://a.example/a_(b)',
      'a: 二 → https://a.example/a)b',
    ]);
  });
});

describe('本文でないものを落とす', () => {
  it('隠れた要素・スクリプト・操作の部品', () => {
    expect(
      mustConvert(
        '<h2>題</h2><p>本文<span hidden>a</span><span aria-hidden="true">b</span><span style="visibility:hidden">c</span><button>コピー</button><select><option>d</option></select><style>e</style><svg><text>f</text></svg></p>',
      ),
    ).toBe('## 題\n\n本文');
  });

  it('見出しの中の、その見出しへのリンク（# や ¶）', () => {
    expect(
      mustConvert(
        '<h2 id="手順"><a href="https://a.example/x#%E6%89%8B%E9%A0%86">手順</a><a href="https://a.example/x#%E6%89%8B%E9%A0%86">¶</a></h2><h3>A と <a href="https://a.example/b#c">B</a></h3>',
      ),
    ).toBe('## 手順\n\n### A と [B](https://a.example/b#c)');
  });
});

describe('書式つきとして変えないもの', () => {
  it.each([
    [
      '段落と改行と装飾だけ',
      '<p>一<br>二</p><div><span style="font-weight:700;color:red">三</span></div>',
    ],
    [
      '文字が URL のままのリンクだけ',
      '<p><a href="https://a.example/x">https://a.example/x</a> を見る</p>',
    ],
    [
      'コードのエディター（等幅の div と span）',
      `<meta charset='utf-8'><div style="color: #d4d4d4;font-family: Consolas, 'Courier New', monospace;white-space: pre;"><div><span style="color: #569cd6;font-weight: bold;"># 題</span></div><br><div><span>- a</span></div></div>`,
    ],
    [
      'コードのエディター（pre だけ）',
      `<html><head></head><body><pre style="background-color:#2b2b2b;font-family:'JetBrains Mono',monospace;">import a<br>import b</pre></body></html>`,
    ],
    ['コードブロックの中の 1 行だけ', '<pre><code class="language-sh">npm install</code></pre>'],
    ['表計算ソフトのセル 1 つ', '<table><tr><td>0012</td></tr></table>'],
    [
      '表計算ソフトの範囲（表の案内を出せなかったもの）',
      '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><body><table><tr><td><b>a</b></td><td>b</td></tr><tr><td>1<br>2</td><td>3</td></tr></table></body></html>',
    ],
    ['中身がすべて落ちる', '<p><img src="https://a.example/a.png"><button>コピー</button></p>'],
    ['空', ''],
  ])('%s', (_, html) => {
    expect(convert(html)).toBeNull();
  });

  it('文字がもう Markdown の原文になっているとき（HTML には記号がない）。コードの中の # は原文とみなさない', () => {
    const html = '<h2>題</h2><p><b>太字</b>と<a href="https://a.example/x">例</a></p>';
    expect(convert(html, '## 題\n\n**太字**と[例](https://a.example/x)')).toBeNull();
    expect(convert(html, '題\n\n太字と[例](https://a.example/x)')).toBeNull();
    expect(convert(html, '題\n太字と例')).not.toBeNull();
    const code = '<h2>題</h2><pre><code>\n# 注釈\nls\n</code></pre>';
    expect(convert(code, '題\n# 注釈\nls')).not.toBeNull();
  });

  it('大きすぎる HTML（文字の数・要素の数・入れ子の深さが上限を超えるもの）', () => {
    const fits = `<h2>題</h2><p>${'あ'.repeat(1000)}</p>`;
    expect(convert(fits)).not.toBeNull();
    expect(convert(`${fits}<!--${'x'.repeat(2_000_000)}-->`)).toBeNull();
    expect(convert(`${fits}${'<i>a</i>'.repeat(20_000)}`)).toBeNull();
    expect(convert(`${fits}${'<blockquote>'.repeat(10)}a`)).not.toBeNull();
    expect(convert(`${fits}${'<blockquote>'.repeat(60)}a`)).toBeNull();
  });

  it('結合したセルを広げると大きすぎる表は、表にせず中身だけを並べる', () => {
    const merged = (rows: number) =>
      `<table>${'<tr><td colspan="1000">a</td><td>b</td></tr>'.repeat(rows)}</table>`;
    expect(mustConvert(`<h2>題</h2>${merged(2)}`)).toContain('| a | |');
    expect(mustConvert(`<h2>題</h2>${merged(20)}`)).not.toContain('|');
  });
});

describe('行の中に入れられるか', () => {
  it('段落 1 つに収まる書式だけなら行の中に入れられ、両端の空白も残す', () => {
    expect(convert('<a href="https://a.example/x">例</a>')).toEqual({
      markdown: '[例](https://a.example/x)',
      inline: true,
      endsInMath: false,
    });
    expect(convert('<b>word</b>&nbsp;', 'word ')).toEqual({
      markdown: '**word** ',
      inline: true,
      endsInMath: false,
    });
  });

  it('前後にすぐ文字が続いても、強調と読まれる所に記号を置く', () => {
    expect(convert('<b>重要。</b>')).toEqual({
      markdown: '**重要**。',
      inline: true,
      endsInMath: false,
    });
    expect(convert('<b>「見出し」</b>')).toEqual({
      markdown: '「**見出し**」',
      inline: true,
      endsInMath: false,
    });
  });

  it('見出し・リスト・2 つの段落は入れられない', () => {
    expect(convert('<h2>題</h2>')?.inline).toBe(false);
    expect(convert('<ul><li>一</li></ul>')?.inline).toBe(false);
    expect(convert('<p><b>一</b></p><p>二</p>')?.inline).toBe(false);
  });
});

it('蛍光ペンの注意事項は太字で示し、隣の取り消しと区別する', async () => {
  const md = mustConvert('<p><mark>交換不可</mark> と <del>保留</del></p>');
  expect(outline(await published(md))).toEqual(['strong: 交換不可', 'del: 保留']);
});

it('検索結果の一致は強調として貼らない', async () => {
  const { searchMark } = await import('../app/styles');
  expect(convert(`<p>今日の<mark class="${searchMark}">予算</mark></p>`)).toBeNull();
});
