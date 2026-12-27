import { mcpSetup } from '../../web/lib/mcp-setup.ts';
import { call } from '../tests/awkward-data.ts';
import { openTerminal } from './claude-code.ts';
import { shots } from './shots.ts';

const mcp = (name: string) => `mcp__plugin_knowledge_knowledge__${name}`;

/** 端末に打つ文と、台本の AI の返事。url は、できたノートのアドレス */
const talk = {
  ja: {
    ask: '問い合わせに早く答えるコツが、ノートにないか調べて',
    answer: (url: string) =>
      `よくある質問への答えを、ノートにまとめておくと早く返せます。\n\n1. 届いた質問を種類ごとに分けます。\n2. 種類ごとに答えの例を書きます。\n\n出典: 問い合わせに早く答えるコツ（手順）\n${url}`,
    request: '会議室の予約のしかたを、ノートの下書きにまとめて',
    drafted: (url: string) =>
      `下書きを作りました。\n\n- タイトル: 会議室の予約のしかた\n- タグ: 案内\n- 内容: 予約する前に確認することと、部屋の一覧\n\n${url}`,
    draftOnly: '公開するまで、自分と共同編集者だけに見えます。',
  },
  en: {
    ask: 'Do we have a note on how to answer questions faster?',
    answer: (url: string) =>
      `Keep answers to common questions in a note, and you can reply right away.\n\n1. Sort the questions you get by type.\n2. Write a sample answer for each type.\n\nSource: Answer questions faster (Steps)\n${url}`,
    request: 'Write a draft note on how to book a meeting room',
    drafted: (url: string) =>
      `I created a draft.\n\n- Title: How to book a meeting room\n- Tag: guide\n- Contents: what to check before you book, and a list of rooms\n\n${url}`,
    draftOnly: 'Only you and your co-editors can see it until you publish it.',
  },
};

shots('claude-code', async ({ page, main, locale, t, sample, notes, confirm, shoot }) => {
  const words = talk[locale];
  await confirm();
  const { secret } = await call<{ secret: string }>(page, 'POST', '/me/tokens', {
    data: { name: sample.token, scopes: ['notes:draft'], expiresInDays: 90 },
  });
  const { origin } = new URL(page.url());
  await page.setViewportSize({ width: 900, height: 900 });
  const terminal = await openTerminal(page);
  try {
    // 「AI とつなぐ」の画面に出るコマンドと同じもの
    const setup = mcpSetup(origin, null, '');
    await terminal.run(setup.plugin);
    await terminal.waitFor('/plugin configure');
    const installed = await terminal.draw('$ claude plugin');
    await shoot('install', installed.area, [
      installed.row('$ claude plugin'),
      installed.row('✔ Installed plugin'),
    ]);

    await terminal.run('clear');
    await terminal.run('claude');
    await terminal.waitFor('Claude Code v');
    await terminal.run(setup.pluginConfigure);
    await terminal.waitFor('Plugin options');
    terminal.press('Down');
    await terminal.waitFor('❯ API');
    await terminal.type(secret, secret.slice(-6));
    const options = await terminal.draw('Plugins  Discover', 'esc to cancel');
    await shoot('configure', options.area, [options.row(secret.slice(-6))]);
    terminal.press('Enter');
    await terminal.waitFor('1 plugin MCP server');

    await terminal.run('/mcp');
    await terminal.waitFor('✔ plugin:knowledge');
    const servers = await terminal.draw('MCP servers', 'esc to close');
    await shoot('connected', servers.area, [servers.row('plugin:knowledge')]);
    terminal.press('Escape');
    await terminal.waitFor('esc to close', false);

    const noteUrl = `${origin}/notes/${notes[2]}`;
    terminal.script(words.ask, [
      () => ({ tool: 'Skill', input: { skill: 'knowledge:search', args: words.ask } }),
      () => ({ tool: mcp('search_notes'), input: { q: sample.word } }),
      () => ({ tool: mcp('get_note'), input: { id: notes[2] } }),
      () => ({ text: words.answer(noteUrl) }),
    ]);
    await terminal.run(words.ask);
    await terminal.waitFor(noteUrl);
    const answered = await terminal.draw(`❯ ${words.ask.slice(0, 10)}`, notes[2]);
    await shoot('search', answered.area, [answered.row(words.ask), answered.row(noteUrl)]);

    let draftUrl = '';
    const { title, markdown, tag } = sample.article;
    terminal.script(words.request, [
      () => ({ tool: mcp('search_notes'), input: { q: title } }),
      () => ({ tool: mcp('get_site_guide'), input: { locale } }),
      () => ({ tool: mcp('list_tags'), input: {} }),
      () => ({
        tool: mcp('create_note'),
        input: { title, markdown, tags: [tag], idempotencyKey: crypto.randomUUID() },
      }),
      (created) => {
        draftUrl = `${origin}/notes/${JSON.parse(created).id}/edit`;
        return { text: `${words.drafted(draftUrl)}\n\n${words.draftOnly}` };
      },
    ]);
    await terminal.run(`/knowledge:write ${words.request}`);
    await terminal.waitFor(words.draftOnly);
    const drafted = await terminal.draw('❯ /knowledge:write', words.draftOnly);
    await shoot('write', drafted.area, [drafted.row('/knowledge:write'), drafted.row(draftUrl)]);

    await page.setViewportSize({ width: 900, height: 760 });
    await page.goto(draftUrl);
    await shoot('draft', page.locator('body'), [
      main.getByRole('textbox', { name: t.Editor.title }),
      main.getByText(t.Editor.aiGenerated, { exact: true }),
      main.getByRole('button', { name: t.Publish.openAction.settings }),
    ]);
  } finally {
    terminal.close();
  }
});
