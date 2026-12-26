import type { Element } from 'hast';
import { fromHtml } from 'hast-util-from-html';
import { render } from 'pele';
import { describe, expect, it } from 'vitest';
import { renderNote } from './index.js';

/** SVG の中の要素名と属性名を数える（無害化で何も落ちていないことを比べる） */
function shape(svg: string): string[] {
  const names: string[] = [];
  for (const m of svg.matchAll(/<([a-zA-Z][\w:-]*)([^>]*)>/g)) {
    names.push(m[1] ?? '');
    for (const a of (m[2] ?? '').matchAll(/\s([\w:-]+)=/g)) names.push(`${m[1]}@${a[1]}`);
  }
  return names.sort();
}

/** Mermaid の図の種類ごとの見本 */
const SAMPLES = {
  flowchart:
    'flowchart TD\n A[開始] --> B{判定}\n B -->|はい| C((OK))\n B -.->|いいえ| D[(DB)]\n subgraph S [まとまり]\n C --> E>旗]\n end\n click A "https://example.com"',
  sequence:
    'sequenceDiagram\n participant A as アリス\n actor B\n A->>B: こんにちは\n Note over A,B: メモ\n loop 毎回\n B-->>A: やあ\n end',
  class: 'classDiagram\n class Animal{\n +String name\n +eat() void\n }\n Animal <|-- Dog',
  state: 'stateDiagram-v2\n [*] --> Still\n Still --> Moving\n Moving --> [*]',
  er: 'erDiagram\n CUSTOMER ||--o{ ORDER : places',
  gantt:
    'gantt\n dateFormat YYYY-MM-DD\n section A\n 作業1 :a1, 2024-01-01, 30d\n 作業2 :after a1, 20d',
  pie: 'pie title ペット\n "犬" : 386\n "猫" : 85',
  gitGraph: 'gitGraph\n commit\n branch dev\n commit\n checkout main\n merge dev',
  mindmap: 'mindmap\n root((中心))\n  A\n   B\n  C',
  xychart: 'xychart-beta\n x-axis [jan, feb]\n y-axis "R" 0 --> 100\n bar [10, 50]\n line [20, 60]',
  // ラベルの書式（斜体・下線・等幅・下付き・上付き・太字・取り消し線）と、支援技術向けの題と説明
  formatted:
    'flowchart LR\n accTitle: 題\n accDescr: 説明\n A["<i>it</i> <u>u</u> <code>c</code> H<sub>2</sub>O x<sup>2</sup> <b>b</b> <s>s</s>"] --> B',
  // ラベル全体が同じ書式のとき（Pele は tspan ではなく text に付ける）
  wholeLabel:
    'flowchart LR\n A[<code>x</code>] --> B[<i>y</i>] --> C[<u>z</u>] --> D[<sub>2</sub>] --> E[<s>w</s>] --> F[<b>v</b>]',
  // 抽象メソッドは斜体、静的メソッドは下線
  classMembers: 'classDiagram\n class A{\n +foo()* void\n +bar()$ int\n }',
  architecture:
    'architecture-beta\n group api(cloud)[API]\n service db(database)[DB] in api\n service s(server)[S] in api\n db:L -- R:s',
};

describe('Mermaid の図', () => {
  it('```mermaid を SVG の図にし、コードブロックとしては出さない', async () => {
    const { html } = await renderNote('```mermaid\nflowchart LR\n  A[書く] --> B[公開する]\n```');
    expect(html).toMatch(
      /^<div class="mermaid" data-source="[^"]*"><svg [^>]*class="pele pele-flowchart"/,
    );
    expect(html).toContain('公開する');
    expect(html).not.toContain('<pre');
    expect(html).not.toContain('code-copy');
  });

  it('図の箱に書いたままの記述を持たせ、「画像をコピー」「ソースをコピー」のボタンを名前なしで付ける（名前は画面が入れる）', async () => {
    const source = 'flowchart LR\n  A["<b>&</b>"] --> B';
    const { html } = await renderNote(`\`\`\`mermaid\n${source}\n\`\`\``);
    const box = fromHtml(html, { fragment: true }).children[0] as Element;
    expect(box.properties.dataSource).toBe(source);
    const actions = box.children.find(
      (child): child is Element => child.type === 'element' && child.tagName === 'div',
    );
    expect(actions?.properties.className).toEqual(['diagram-actions']);
    expect(
      actions?.children.map((b) => [
        b.type === 'element' && b.properties,
        b.type === 'element' && b.children.map((t) => (t.type === 'text' ? t.value : '')).join(''),
      ]),
    ).toEqual([
      [{ type: 'button', className: ['diagram-copy'], dataCopy: 'image' }, ''],
      [{ type: 'button', className: ['diagram-copy'], dataCopy: 'source' }, ''],
    ]);
  });

  it.each(Object.entries(SAMPLES))(
    '%s の図は、Pele が描いた要素と属性を落とさずに出す',
    async (_kind, source) => {
      const { html } = await renderNote(`\`\`\`mermaid\n${source}\n\`\`\``);
      const svg = /<svg[\s\S]*<\/svg>/.exec(html)?.[0] ?? '';
      // id は図ごとに付け直すので、値ではなく属性があることだけを比べる
      expect(shape(svg)).toEqual(shape(render(source).svg));
    },
  );

  it('図の文字に書いた HTML やスクリプト、javascript: のリンクは図に入らない', async () => {
    const { html } = await renderNote(
      '```mermaid\nflowchart LR\n  A["<img src=x onerror=alert(1)><script>alert(2)</script>"] --> B\n  click B "javascript:alert(3)"\n```',
    );
    const svg = /<svg[\s\S]*<\/svg>/.exec(html)?.[0] ?? '';
    expect(svg).not.toMatch(/<script|<img|onerror|javascript:/i);
    // 書いたままの記述は属性の値に入るだけで、要素にはならない
    const box = fromHtml(html, { fragment: true }).children[0] as Element;
    expect(box.properties.dataSource).toContain('<script>alert(2)</script>');
    expect(html.replace(/ data-source="[^"]*"/, '')).not.toMatch(
      /<script|<img|onerror|javascript:/i,
    );
  });

  it('描けない書き方なら、何行目で描けなかったかを出し、コードブロックを残す', async () => {
    const { html } = await renderNote('```mermaid\nflowchart LR\n  A -->\n```');
    expect(html).toContain('<p class="mermaid-error" role="note" data-line="2"></p>');
    expect(html).toMatch(/<pre><code class="[^"]*language-mermaid">flowchart LR/);
  });

  it('accTitle・accDescr の題と説明は、図ごとに違う id で svg に結び付ける', async () => {
    const diagram = '```mermaid\nflowchart LR\n accTitle: 題\n accDescr: 説明\n A --> B\n```';
    const { html } = await renderNote(`${diagram}\n\n${diagram}`);
    const ids = [...html.matchAll(/<(?:title|desc) id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(['mermaid:1:title', 'mermaid:1:desc', 'mermaid:2:title', 'mermaid:2:desc']);
    expect(html).toContain('aria-labelledby="mermaid:1:title" aria-describedby="mermaid:1:desc"');
    expect(html).toContain('aria-labelledby="mermaid:2:title" aria-describedby="mermaid:2:desc"');
  });

  it('図の id は、見出しのアンカー（slugify は「:」を残さない）と重ならない', async () => {
    const { html } = await renderNote(
      '# Mermaid 1 title\n\n```mermaid\nflowchart LR\n accTitle: 題\n A --> B\n```',
    );
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
