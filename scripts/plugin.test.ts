import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mcpSetup } from '../apps/web/lib/mcp-setup';

const root = join(import.meta.dirname, '..');
const plugin = join(root, 'plugins/knowledge');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

describe('プラグインの定義', () => {
  const manifest = JSON.parse(read('plugins/knowledge/.claude-plugin/plugin.json'));
  const skills = readdirSync(join(plugin, 'skills'));
  const skill = (name: string) => read(`plugins/knowledge/skills/${name}/SKILL.md`);

  it('マーケットプレイスの名前と置き場所がプラグインと合い、版は plugin.json だけに書く', () => {
    const [entry, ...others] = JSON.parse(read('.claude-plugin/marketplace.json')).plugins;
    expect(others).toEqual([]);
    expect(entry.name).toBe(manifest.name);
    expect(join(root, entry.source)).toBe(plugin);
    expect(entry).not.toHaveProperty('version');
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it.each(['plugins/knowledge/README.md', 'plugins/knowledge/README.en.md'])(
    '画面と %s の入れ方が、プラグインとマーケットプレイスの名前・設定と合う',
    (path) => {
      const { plugin: command, pluginConfigure } = mcpSetup(
        'https://knowledge.example.com',
        null,
        '<token>',
      );
      const repository = new URL(manifest.repository).pathname.slice(1);
      const install = `claude plugin install ${manifest.name} --marketplace ${repository} `;
      const readme = read(path);
      const marketplace = JSON.parse(read('.claude-plugin/marketplace.json')).name;
      expect(command).toContain(install);
      expect(readme).toContain(install);
      // 秘密の値は、コマンドの履歴と引数に残らないよう、あとから入力してもらう
      const notSecret = Object.keys(manifest.userConfig).filter(
        (key) => !manifest.userConfig[key].sensitive,
      );
      for (const text of [command, readme]) {
        expect(Array.from(text.matchAll(/--config "?(\w+)=/g), ([, key]) => key)).toEqual(
          notSecret,
        );
      }
      expect(pluginConfigure).toBe(`/plugin configure ${manifest.name}@${marketplace}`);
      expect(readme).toContain(pluginConfigure);
      for (const locale of ['ja', 'en']) {
        expect(
          JSON.parse(read(`apps/web/messages/${locale}.json`)).McpGuide.pluginUpdate,
        ).toContain(marketplace);
      }
      expect(readme).toContain(marketplace);
    },
  );

  it.each([
    'plugins/knowledge/README.md',
    'plugins/knowledge/README.en.md',
    'packages/manual/pages/ja/claude-code.md',
    'packages/manual/pages/en/claude-code.md',
  ])('%s の表に、ある Skill がすべて載っている', (path) => {
    const listed = Array.from(read(path).matchAll(/^\| `\/knowledge:(\w+)`/gm), ([, name]) => name);
    expect(listed.toSorted()).toEqual(skills.toSorted());
  });

  it('トークンは秘密の値として受け取り、Skill の文に埋め込まない', () => {
    expect(manifest.userConfig.token.sensitive).toBe(true);
    for (const name of skills) expect(skill(name)).not.toContain('user_config.token');
  });

  it.each(skills)('%s の名前がフォルダーと合い、挙げたツールと設定がすべてある', (name) => {
    const text = skill(name);
    expect(text).toMatch(new RegExp(`^---\\n+name: ${name}\\ndescription: \\S`));
    const tools = [
      ...read('apps/api/src/mcp.ts').matchAll(
        /\b(?:tool\(\s*contract[\w.]+,|actionTool\()\s*'(\w+)'/g,
      ),
    ];
    expect(tools.map(([, tool]) => tool)).toEqual(
      expect.arrayContaining([...text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map(([, tool]) => tool)),
    );
    expect(Object.keys(manifest.userConfig)).toEqual(
      expect.arrayContaining([...text.matchAll(/\$\{user_config\.(\w+)\}/g)].map(([, key]) => key)),
    );
  });
});

describe('inline-html', () => {
  const script = join(plugin, 'skills/write/scripts/inline-html.mjs');
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'inline-html-'));
  });
  afterEach(() => rmSync(folder, { recursive: true }));

  const put = (path: string, content: string | Buffer) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  };
  /** report/index.html をまとめ、できた HTML と表示を返す */
  const inline = (html: string | Buffer, ...args: string[]) => {
    put('report/index.html', html);
    const output = execFileSync(
      process.execPath,
      [script, join(folder, 'report/index.html'), join(folder, 'out.html'), ...args],
      { encoding: 'utf8' },
    );
    return { html: readFileSync(join(folder, 'out.html'), 'utf8'), output };
  };
  const data = (type: string, content: string) =>
    `data:${type};base64,${Buffer.from(content).toString('base64')}`;

  it('画像・CSS・スクリプトを data: の URL にし、ほかの属性はそのまま残す', () => {
    put('report/a b.png', 'png');
    put('report/2x.png', '2x');
    put('report/main.js', '"</script>"');
    put('report/style.css', 'p{}');
    const { html, output } = inline(
      `<link rel="stylesheet" media="print" href="style.css"><img alt="1 > 0" src='a%20b.png?v=1' srcset="2x.png 2x, a%20b.png 1x"><script defer src=./main.js></script>`,
    );
    expect(html).toBe(
      `<link rel="stylesheet" media="print" href="${data('text/css', 'p{}')}"><img alt="1 > 0" src="${data('image/png', 'png')}" srcset="${data('image/png', '2x')} 2x, ${data('image/png', 'png')} 1x"><script defer src="${data('text/javascript', '"</script>"')}"></script>`,
    );
    expect(output).toContain('5 か所');
    expect(output).not.toContain('埋め込めなかった');
  });

  it('CSS の中の画像・フォント・別の CSS も、その CSS の場所から探して埋め込む', () => {
    put('report/css/main.css', '@import "sub/more.css"; b{background:url(../bg.png)}');
    put('report/css/sub/more.css', '@font-face{src:url("f.woff2")}');
    put('report/css/sub/f.woff2', 'font');
    put('report/bg.png', 'bg');
    const more = `@font-face{src:url("${data('font/woff2', 'font')}")}`;
    const main = `@import "${data('text/css', more)}"; b{background:url("${data('image/png', 'bg')}")}`;
    const { html } = inline(
      `<link href="css/main.css" rel="stylesheet"><style>i{background:url(bg.png)}</style><p style="background:url('bg.png')">`,
    );
    expect(html).toBe(
      `<link href="${data('text/css', main)}" rel="stylesheet"><style>i{background:url("${data('image/png', 'bg')}")}</style><p style="background:url(&quot;${data('image/png', 'bg')}&quot;)">`,
    );
  });

  it('フォルダーの外のファイルは、読んでよいと渡されるまで埋め込まない', () => {
    put('secret.png', 'secret');
    const source = '<img src="../secret.png">';
    const refused = inline(source);
    expect(refused.html).toBe(source);
    expect(refused.output).toContain('../secret.png（読んでよいフォルダーの外）');
    symlinkSync(join(folder, 'secret.png'), join(folder, 'report/link.png'));
    expect(inline('<img src="link.png">').output).toContain('link.png（読んでよいフォルダーの外）');
    expect(inline(source, folder).html).toContain(data('image/png', 'secret'));
  });

  it('埋め込めないものは元のまま残して、理由と一緒に知らせる', () => {
    put('report/main.js', "import './part.js';");
    const source =
      '<img src="none.png"><img src="https://example.com/a.png"><img src="//example.com/b.png"><img src="file://example.com/s/e.png"><iframe src="c.html"></iframe><track src="d.vtt"><script type="module" src="main.js"></script>';
    const { html, output } = inline(source);
    expect(html).toContain('<img src="none.png"><img src="https://example.com/a.png">');
    expect(output).toContain('none.png（ファイルがない）');
    expect(output).toContain('https://example.com/a.png（外部の URL）');
    expect(output).toContain('//example.com/b.png（外部の URL）');
    expect(output).toContain('file://example.com/s/e.png（外部の URL）');
    expect(output).toContain('c.html（iframe は埋め込めない）');
    expect(output).toContain('d.vtt（track は埋め込めない）');
    expect(output).toContain('./part.js（main.js が読み込む別のスクリプト）');
  });

  it('互いに読み込む CSS で止まらない', () => {
    put('report/a.css', '@import "b.css";');
    put('report/b.css', '@import "a.css";');
    const { output } = inline('<link rel="stylesheet" href="a.css">');
    expect(output).toContain('a.css（CSS が互いに読み込んでいる）');
  });

  it('CSS の詰めた @import・image-set() の文字列・エスケープした名前も埋め込む', () => {
    put('report/b.css', 'p{}');
    put('report/a b.png', 'png');
    const { html, output } = inline(
      '<style>@import"b.css";i{background:image-set("a b.png" 1x)}b{background:url(a\\ b.png)}</style>',
    );
    const png = data('image/png', 'png');
    expect(html).toBe(
      `<style>@import "${data('text/css', 'p{}')}";i{background:image-set("${png}" 1x)}b{background:url("${png}")}</style>`,
    );
    expect(output).not.toContain('埋め込めなかった');
  });

  it('すでに data: の URL になっている大きな画像があっても変換できる', () => {
    const source = `<style>a{b:url(data:image/png;base64,${'A'.repeat(20_000_000)})}</style>`;
    expect(inline(source).html === source).toBe(true);
  });

  it('URL の # から後ろを残し、中身と合わなくなる integrity は外す', () => {
    put('report/a.mp4', 'mp4');
    put('report/a.css', 'p{}');
    const { html } = inline(
      '<video src="a.mp4#t=10"></video><link integrity="sha384-x" rel="stylesheet" href="a.css"><script integrity="sha384-y" src="https://example.com/a.js"></script>',
    );
    expect(html).toBe(
      `<video src="${data('video/mp4', 'mp4')}#t=10"></video><link rel="stylesheet" href="${data('text/css', 'p{}')}"><script integrity="sha384-y" src="https://example.com/a.js"></script>`,
    );
  });

  it('HTML の中のスクリプトが読み込む手元のスクリプトも、埋め込めないものとして知らせる', () => {
    const { output } = inline(
      `<script type="module">import './app.js'; import 'https://example.com/b.js'</script>`,
    );
    expect(output).toContain('./app.js（HTML の中のスクリプトが読み込む別のスクリプト）');
    expect(output).not.toContain('b.js');
  });

  it('入力欄の中の見本は変えず、style で始まる名前の要素の中は埋め込む', () => {
    put('report/a.png', 'png');
    const sample = '<textarea><img src="a.png"></textarea>';
    const { html } = inline(`${sample}<style-guide><img src="a.png"></style-guide>`);
    expect(html).toBe(
      `${sample}<style-guide><img src="${data('image/png', 'png')}"></style-guide>`,
    );
  });

  it('コメント・スクリプトの中・ページの中へのリンクは変えない', () => {
    put('report/a.png', 'png');
    const source = `<!-- <img src="a.png"> --><script>x = '<img src="a.png">'</script><svg><use href="#i"/></svg><a href="a.png">`;
    const { html, output } = inline(source);
    expect(html).toBe(source);
    expect(output).not.toContain('埋め込めなかった');
  });

  it('UTF-8 でない HTML の文字を壊さない', () => {
    put('report/a.png', 'png');
    const title = Buffer.from([0x95, 0x5c, 0x8e, 0xa6]); // Shift_JIS の「表示」
    inline(Buffer.concat([title, Buffer.from('<img src="a.png">')]));
    expect(readFileSync(join(folder, 'out.html')).subarray(0, 4)).toEqual(title);
  });

  it('日本語のファイル名を探せて、元の HTML への上書きは断る', () => {
    put('report/図.png', 'zu');
    expect(inline('<img src="図.png">').html).toContain(data('image/png', 'zu'));
    const index = join(folder, 'report/index.html');
    expect(() => execFileSync(process.execPath, [script, index, index], { stdio: 'pipe' })).toThrow(
      '別のファイルにする',
    );
    const link = join(folder, 'link.html');
    symlinkSync(index, link);
    expect(() => execFileSync(process.execPath, [script, index, link], { stdio: 'pipe' })).toThrow(
      '別のファイルにする',
    );
    expect(readFileSync(index, 'utf8')).toBe('<img src="図.png">');
  });
});
