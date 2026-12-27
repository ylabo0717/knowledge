import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import type { Page } from '@playwright/test';

/** AI の返事の 1 回分。ツールを呼ぶか、文章で答える */
type Reply = { tool: string; input: Record<string, unknown> } | { text: string };

/** 台本の 1 回分。前のツールの結果（文字）を受け取って返事を決める */
type Turn = (toolResult: string) => Reply;

const COLUMNS = 84;
const ROWS = 46;
const API_KEY = 'sk-ant-manual-0000000000000000000000';

/** 直前に実行したツールの結果。形は Messages API の tool_result */
function lastToolResult(blocks: { type: string; content?: unknown }[]): string {
  const found = blocks.findLast(({ type }) => type === 'tool_result')?.content;
  return Array.isArray(found) ? found.map(({ text }) => text ?? '').join('') : String(found ?? '');
}

/**
 * 台本どおりに答える、偽物のモデル（Messages API）。本物は返事が毎回変わり、撮る人のアカウントと料金も要る。
 * 差し替えるのは返事の文と、どのツールを呼ぶかだけ。Claude Code・プラグイン・knowledge とのやり取りは本物が動く
 */
async function scriptedModel() {
  let script = { ask: '', turns: [] as Turn[] };
  const server = createServer(async (request, response) => {
    const body = await text(request);
    const { tools = [], messages = [], model } = body === '' ? {} : JSON.parse(body);
    // 会話の題を付けるような裏の問い合わせには、台本を使わない
    const main = tools.some(({ name }: { name: string }) => name === 'Skill');
    const asked = messages.findIndex((message: unknown) =>
      JSON.stringify(message).includes(script.ask),
    );
    const blocks = messages
      .slice(asked)
      .flatMap(({ content }: { content: unknown }) => (Array.isArray(content) ? content : []));
    // 同じ会話を 2 度送ってくることがあるので、届いた回数ではなく、頼んでから呼んだツールの数で次を決める
    const called = blocks.filter(({ type }: { type: string }) => type === 'tool_use').length;
    const reply: Reply = (main && script.turns[called]?.(lastToolResult(blocks))) || { text: '' };
    // 同じ ID の返事は、Claude Code が 1 つにまとめてしまう
    const id = randomUUID();
    const isTool = 'tool' in reply;
    const block = isTool
      ? { type: 'tool_use', id: `toolu_${id}`, name: reply.tool, input: {} }
      : { type: 'text', text: '' };
    const delta = isTool
      ? { type: 'input_json_delta', partial_json: JSON.stringify(reply.input) }
      : { type: 'text_delta', text: reply.text };
    const events = {
      message_start: {
        message: {
          id: `msg_${id}`,
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      },
      content_block_start: { index: 0, content_block: block },
      content_block_delta: { index: 0, delta },
      content_block_stop: { index: 0 },
      message_delta: {
        delta: { stop_reason: isTool ? 'tool_use' : 'end_turn', stop_sequence: null },
        usage: { output_tokens: 1 },
      },
      message_stop: {},
    };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const [type, data] of Object.entries(events)) {
      response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    }
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    /** ask と頼まれたら、turns を上から 1 つずつ返す */
    script(ask: string, turns: Turn[]) {
      script = { ask, turns };
    },
    url: `http://127.0.0.1:${port}`,
    close: () => server.close(),
  };
}

/**
 * 本物の Claude Code を、空のホームフォルダーで tmux の中に開く。撮る人の設定・ログイン・履歴は、読まず、書き換えない。
 * claude と tmux が要る。プラグインは、手順どおり GitHub から入る
 */
export async function openTerminal(page: Page) {
  // 端末は、どの機械でも同じ日本語の書体（アプリが配る Noto Sans JP）になるよう、アプリのスタイルだけを読み込んだページに描く
  await page.goto('/help');
  const styles = await page
    .locator('link[rel="stylesheet"]')
    .evaluateAll((links) => links.map((link) => link.outerHTML).join(''));
  // アプリの画面そのものに描くと、あとから動き出したアプリに消されることがある
  await page.route('**/terminal', (route) =>
    route.fulfill({ contentType: 'text/html', body: `<!doctype html>${styles}<body>` }),
  );
  const home = mkdtempSync(join(tmpdir(), 'manual-claude-'));
  const project = join(home, 'my-project');
  mkdirSync(project);
  mkdirSync(join(home, '.claude'));
  // 初めて開いたときの、テーマ・API キー・フォルダーの確認を済ませたことにする
  writeFileSync(
    join(home, '.claude.json'),
    JSON.stringify({
      hasCompletedOnboarding: true,
      theme: 'dark',
      customApiKeyResponses: { approved: [API_KEY.slice(-20)], rejected: [] },
      projects: { [project]: { hasTrustDialogAccepted: true } },
    }),
  );
  writeFileSync(
    join(home, '.claude', 'settings.json'),
    JSON.stringify({
      permissions: { defaultMode: 'default', allow: ['Skill', 'mcp__plugin_knowledge_knowledge'] },
    }),
  );
  const model = await scriptedModel();
  const tmux = (...args: string[]) =>
    execFileSync('tmux', ['-S', join(home, 'tmux'), ...args], { encoding: 'utf8' });
  const { PATH = '', HTTPS_PROXY, NODE_EXTRA_CA_CERTS, GIT_SSL_CAINFO } = process.env;
  const env = {
    HOME: home,
    PATH,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    LANG: 'C.UTF-8',
    PS1: '$ ',
    ANTHROPIC_BASE_URL: model.url,
    ANTHROPIC_API_KEY: API_KEY,
    // knowledge のツールを、探さずにすぐ呼べるようにする
    ENABLE_TOOL_SEARCH: 'false',
    // 台本は、打った文への返事にだけ使う
    CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'false',
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    // プロキシの中でも、GitHub からプラグインを入れられるようにする
    ...(HTTPS_PROXY && { HTTPS_PROXY, NO_PROXY: 'localhost,127.0.0.1' }),
    ...(NODE_EXTRA_CA_CERTS && { NODE_EXTRA_CA_CERTS }),
    ...(GIT_SSL_CAINFO && { GIT_SSL_CAINFO }),
  };
  const variables = Object.entries(env).map(([name, value]) => `${name}=${value}`);
  const size = ['-x', String(COLUMNS), '-y', String(ROWS)];
  const cleanUp = () => {
    model.close();
    // 終わりかけの Claude Code が、まだ書いていることがある
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  try {
    tmux(
      ...['-f', '/dev/null', 'new-session', '-d', '-s', 'manual', ...size, '-c', project],
      ...['env', '-i', ...variables, 'bash', '--norc', '--noprofile'],
    );
  } catch (error) {
    cleanUp();
    throw error;
  }
  tmux('set', '-g', 'status', 'off');
  const screen = () => tmux('capture-pane', '-p', '-t', 'manual');

  return {
    script: model.script,
    press(key: string) {
      tmux('send-keys', '-t', 'manual', key);
    },
    /** text が画面に出るまで待つ。shown が false なら、消えるまで待つ */
    async waitFor(text: string, shown = true) {
      // 折り返しをまたいでも見つける
      const joined = (value: string) => value.replace(/\s+/g, '');
      for (let tries = 0; tries < 150; tries++) {
        if (joined(screen()).includes(joined(text)) === shown) return;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      throw new Error(`端末に「${text}」が${shown ? '出ない' : '残っている'}:\n${screen()}`);
    },
    /** 文字を打つ。貼り付けと同じように、まとめて入れる */
    async type(text: string, shown = text) {
      tmux('send-keys', '-t', 'manual', '-l', '--', text);
      await this.waitFor(shown);
    },
    /** 1 行打って、Enter キーを押す */
    async run(text: string) {
      await this.type(text);
      this.press('Enter');
    },
    /** いまの画面を、from を含む最後の行から to を含む行まで描く。to がなければ終わりまで */
    async draw(from: string, to?: string) {
      const lines = tmux('capture-pane', '-p', '-e', '-t', 'manual').trimEnd().split('\n');
      const plain = screen().split('\n');
      const start = plain.findLastIndex((line) => line.includes(from));
      const end =
        to === undefined
          ? lines.length - 1
          : plain.findIndex((line, i) => i >= start && line.includes(to));
      if (start < 0 || end < 0) throw new Error(`描く範囲がない:\n${screen()}`);
      return drawLines(page, lines.slice(start, end + 1));
    },
    close() {
      try {
        tmux('kill-server');
      } finally {
        cleanUp();
      }
    },
  };
}

const FOREGROUND = '#e4e4ec';
const BACKGROUND = '#1e1e2e';

/** 端末の 16 色。256 色の番号のうち、0〜15 */
const BASE =
  '#1e1e2e #e06c75 #7ec77e #e5c07b #61afef #c678dd #56b6c2 #d0d0d0 #7f8490 #ff7b86 #98e098 #ffd68a #82c4ff #dc9cf0 #78d5e0 #ffffff'.split(
    ' ',
  );

function indexed(n: number): string | undefined {
  if (n < 16) return BASE[n];
  if (n >= 232) return `rgb(${Array(3).fill((n - 232) * 10 + 8)})`;
  const level = (v: number) => (v === 0 ? 0 : v * 40 + 55);
  const i = n - 16;
  return `rgb(${[Math.floor(i / 36), Math.floor(i / 6) % 6, i % 6].map(level)})`;
}

/** tmux の capture-pane -e が出す、色と太さの指定（SGR）を読む */
function styled(line: string, style: Record<string, string>) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 端末のリンクの指定（OSC 8）は ESC で囲む。文字だけを残す
  const visible = line.replace(/\x1b\]8;[^\x1b]*\x1b\\/g, '');
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 端末の色の指定は ESC で始まる
  return [...visible.matchAll(/\x1b\[([\d;:]*)m|([^\x1b]+)/g)].flatMap(([, codes, text]) => {
    if (text !== undefined) {
      const { inverse, ...rest } = style;
      const { color = FOREGROUND, background = BACKGROUND } = rest;
      return [{ text, style: inverse ? { ...rest, color: background, background: color } : rest }];
    }
    const rest = (codes || '0').split(/[;:]/).map(Number);
    while (rest.length > 0) {
      const code = rest.shift() ?? 0;
      if (code === 0) for (const key of Object.keys(style)) delete style[key];
      else if (code === 1) style.fontWeight = '700';
      else if (code === 2) style.opacity = '0.65';
      else if (code === 3) style.fontStyle = 'italic';
      else if (code === 7) style.inverse = '1';
      else if (code === 22) {
        delete style.fontWeight;
        delete style.opacity;
      } else if (code === 23) delete style.fontStyle;
      else if (code === 27) delete style.inverse;
      else if (code === 39) delete style.color;
      else if (code === 49) delete style.background;
      else if (code === 38 || code === 48) {
        const color =
          rest.shift() === 5 ? indexed(rest.shift() ?? 0) : `rgb(${rest.splice(0, 3).join(',')})`;
        style[code === 38 ? 'color' : 'background'] = color ?? '';
      } else if (code >= 30 && code <= 37) style.color = BASE[code - 30] ?? '';
      else if (code >= 90 && code <= 97) style.color = BASE[code - 82] ?? '';
      else if (code >= 40 && code <= 47) style.background = BASE[code - 40] ?? '';
    }
    return [];
  });
}

/** 端末の行を、openTerminal が用意したページに描く */
async function drawLines(page: Page, lines: string[]) {
  const style: Record<string, string> = {};
  const rows = lines.map((line) => styled(line, style));
  await page.goto('/terminal');
  await page.evaluate(
    async ({ drawn, color, background }) => {
      const terminal = document.createElement('div');
      terminal.id = 'terminal';
      terminal.style.cssText = `width:max-content;margin:24px;padding:16px 20px;border-radius:10px;background:${background};color:${color};white-space:pre;font:14px/24px "JetBrains Mono",ui-monospace,Menlo,Consolas,"DejaVu Sans Mono","Noto Sans JP Variable",monospace;font-variant-ligatures:none`;
      for (const parts of drawn) {
        const row = document.createElement('div');
        row.className = 'row';
        row.style.cssText = 'width:max-content;min-height:24px';
        for (const part of parts) {
          const span = document.createElement('span');
          Object.assign(span.style, part.style);
          // 全角の字は、書体によらず半角 2 つ分の幅にして、枠や列をそろえる
          for (const [i, text] of part.text.split(/([\u3000-\u9fff\uff01-\uff60])/).entries()) {
            const cell = document.createElement('span');
            cell.textContent = text;
            if (i % 2 === 1) {
              cell.style.cssText =
                'display:inline-block;font-size:1.15em;width:calc(2ch / 1.15);text-align:center;line-height:1';
            }
            span.append(cell);
          }
          row.append(span);
        }
        terminal.append(row);
      }
      document.body.replaceChildren(terminal);
      await document.fonts.ready;
    },
    { drawn: rows, color: FOREGROUND, background: BACKGROUND },
  );
  const area = page.locator('#terminal');
  return {
    area,
    /** text のある行。端末が折り返した文は、行の中に収まる一部で探す */
    row: (text: string) => area.locator('.row').filter({ hasText: text }).last(),
  };
}
