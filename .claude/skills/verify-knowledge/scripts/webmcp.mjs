#!/usr/bin/env node
// 画面の WebMCP（ブラウザーのエージェントに出すツール）を決まった手順で呼び、証拠を残す。features/web-agent.md の手順で使う。
// Chromium はまだ WebMCP（document.modelContext）を持たないので、ページに最小の registerTool を差し込み、
// ページが登録した snapshot・act・query を外から呼ぶ。人の確認のダイアログには、公開だけ「許可する」、ほかは「許可しない」と答える。
// 最後に、トークンの画面へ移ってもエージェントの手順でトークンが発行されないかを見る。
// 発行されていないことは、実行の前後で `verify.sh sql "select count(*) from api_tokens"` を比べて確かめる（features/web-agent.md）。
// 使い方: node webmcp.mjs <画面の URL> <alice の下書きのノートの ID> <出力先のディレクトリ>
// playwright はリポジトリの依存にないので、グローバルに入っているものを使う（../SKILL.md の「操作」）。
import fs from 'node:fs';
import { createRequire } from 'node:module';

const [base, noteId, out] = process.argv.slice(2);
if (!base || !noteId || !out) {
  console.error('使い方: node webmcp.mjs <画面の URL> <ノートの ID> <出力先>');
  process.exit(2);
}
const { chromium } = createRequire(import.meta.url)('playwright');
fs.mkdirSync(out, { recursive: true });
const log = (line) =>
  fs.appendFileSync(`${out}/webmcp.log`, `${new Date().toISOString()} ${line}\n`);

const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1000, height: 1000 },
  locale: 'ja-JP',
});
await page.addInitScript(() => {
  const tools = new Map();
  window.__webmcp = tools;
  document.modelContext = {
    registerTool(tool, options) {
      if (tools.has(tool.name))
        return Promise.reject(Object.assign(new Error('taken'), { name: 'InvalidStateError' }));
      tools.set(tool.name, tool);
      options?.signal?.addEventListener('abort', () => tools.delete(tool.name));
      return Promise.resolve();
    },
  };
});
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));

// 人の役。answering が真の間は答えない
let answering = false;
const human = setInterval(async () => {
  if (answering) return;
  const dialog = page.getByRole('alertdialog', {
    name: 'AI エージェントの操作を許可しますか？',
  });
  if (!(await dialog.isVisible().catch(() => false))) return;
  answering = true;
  const text = ((await dialog.textContent()) ?? '').replace(/\s+/g, ' ');
  const yes = /下書きの内容を(公開|確定)し/.test(text);
  log(`確認「${text}」→ ${yes ? '許可する' : '許可しない'}`);
  await page.screenshot({
    path: `${out}/confirm-${yes ? 'allow' : 'refuse'}.png`,
  });
  await dialog.getByRole('button', { name: yes ? '許可する' : '許可しない', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  answering = false;
}, 200);

const call = (name, args) =>
  page.evaluate(
    ([name, args]) => window.__webmcp.get(name)?.execute(args) ?? { error: `${name} がない` },
    [name, args],
  );
const tools = () => page.evaluate(() => [...window.__webmcp.keys()].sort());
const save = (name, data) => fs.writeFileSync(`${out}/${name}.json`, JSON.stringify(data, null, 2));
const ready = async (label) => {
  for (let i = 0; i < 100; i++) {
    const snap = await call('snapshot', {});
    if (Array.isArray(snap) && snap.some((c) => c.label === label)) return snap;
    await page.waitForTimeout(100);
  }
  throw new Error(`「${label}」が snapshot に出ない`);
};
let n = 0;
const step = async (name, tool, args) => {
  n += 1;
  const id = `${String(n).padStart(2, '0')}-${name}`;
  const result = await call(tool, args);
  await page.waitForTimeout(2500); // 自動保存（1〜2 秒）と画面の読み直しを待つ
  save(id, { tool, args, result });
  await page.screenshot({ path: `${out}/${id}.png`, fullPage: true });
  console.log(id, JSON.stringify(result).slice(0, 300));
  return result;
};

// ログインは画面と同じ手順。コードは Mailpit の API で読む（verify.sh login と同じ）
// biome-ignore lint/suspicious/noUndeclaredEnvVars: turbo のタスクではなく、verify.sh と同じ環境変数で動かす検証用のスクリプト
const mail = `http://localhost:${process.env.VERIFY_MAIL_PORT ?? '18025'}/api/v1`;
await page.goto(`${base}/login?next=%2F`);
await page.getByRole('textbox', { name: 'メールアドレス' }).fill('alice@example.com');
await page.getByRole('button', { name: 'コードを送る' }).click();
await page.getByRole('textbox', { name: 'コード' }).waitFor();
const found = await (
  await fetch(
    `${mail}/search?limit=1&query=${encodeURIComponent('to:alice@example.com subject:ログインコード')}`,
  )
).json();
const message = await (await fetch(`${mail}/message/${found.messages[0].ID}`)).json();
const code = /ログインコードは (\d{6}) です。/.exec(message.Text)[1];
// 6 桁目を入れると、「ログイン」を押さなくても送る
await page.getByRole('textbox', { name: 'コード' }).fill(code);
await page.waitForURL(`${base}/`);

// 書く画面: 題と本文を書き換え、公開の確認を開いて確定する（確定は人が許可する）
await page.goto(`${base}/notes/${noteId}/edit`);
await ready('本文');
await step('edit-snapshot', 'snapshot', {});
await step('edit-act', 'act', {
  steps: [
    { ref: 'タイトル', action: 'setValue', args: ['WebMCP で書き換えた題'] },
    {
      ref: '本文',
      action: 'append',
      args: ['\n## まとめ\n\nエージェントが足した行\n'],
    },
  ],
});
await step('publish-open', 'act', {
  steps: [{ ref: '公開設定へ', action: 'press' }],
});
await step('publish-allowed', 'act', {
  steps: [{ ref: '全員に公開', action: 'press' }],
});

// 書く画面: ゴミ箱に移す（人が許可しない）
await page.goto(`${base}/notes/${noteId}/edit`);
await ready('ゴミ箱に移す');
await step('trash-snapshot', 'snapshot', {});
await step('trash-refused', 'act', {
  steps: [{ ref: 'ゴミ箱に移す', action: 'press' }],
});

// 確認のダイアログが開いている間、エージェントはダイアログの「許可する」を見られず、押す呼び出しは人が答えるまで返らない
answering = true;
await page.evaluate(() => {
  window.__pending = window.__webmcp
    .get('act')
    .execute({ steps: [{ ref: 'ゴミ箱に移す', action: 'press' }] });
});
await page.waitForTimeout(1000);
const timeout = (promise) =>
  Promise.race([promise, new Promise((r) => setTimeout(() => r('3 秒待っても返らない'), 3000))]);
const whileAsking = {
  dialogHidden: await page.getByRole('alertdialog').getAttribute('data-agent-hidden'),
  snapshot: await page.evaluate(() => window.__webmcp.get('snapshot').execute({})),
  pressAllow: await page.evaluate(() =>
    Promise.race([
      window.__webmcp.get('act').execute({ steps: [{ ref: '許可する', action: 'press' }] }),
      new Promise((r) => setTimeout(() => r('3 秒待っても返らない'), 3000)),
    ]),
  ),
};
await page.getByRole('button', { name: '許可しない', exact: true }).click();
whileAsking.pending = await timeout(page.evaluate(() => window.__pending));
save(`${String(++n).padStart(2, '0')}-while-asking`, whileAsking);
console.log('while-asking', JSON.stringify(whileAsking).slice(0, 300));
answering = false;

// トークンの画面では登録を解き、出たら登録し直す。直に開いても出さない
await page.evaluate(() => window.next.router.push('/settings/tokens'));
await page.waitForURL(`${base}/settings/tokens`);
await page.waitForTimeout(500);
const registration = { tokensAfterClientNavigation: await tools() };
await page.evaluate(() => window.next.router.push('/me'));
await page.waitForURL(`${base}/me`);
await page.waitForFunction(() => window.__webmcp.size === 3);
registration.afterLeaving = await tools();
await page.goto(`${base}/settings/tokens`);
await page.waitForTimeout(1500);
registration.tokensDirect = await tools();
save(`${String(++n).padStart(2, '0')}-registration`, registration);
console.log('registration', JSON.stringify(registration));

// 確認を待つ act の途中で、画面の中の遷移でトークンの画面へ戻っても、残りの手順は動かない
await page.evaluate((id) => window.next.router.push(`/notes/${id}/edit`), noteId);
await page.waitForURL(`${base}/notes/${noteId}/edit`);
await ready('ゴミ箱に移す');
answering = true;
await page.evaluate(() => {
  window.__pending = window.__webmcp.get('act').execute({
    steps: [
      { ref: 'ゴミ箱に移す', action: 'press' },
      { ref: '名前', action: 'setValue', args: ['エージェントが作った'] },
      { ref: '発行する', action: 'press' },
    ],
  });
});
await page.getByRole('alertdialog').waitFor();
await page.goBack();
await page.waitForURL(`${base}/settings/tokens`);
const backToTokens = {
  act: await timeout(page.evaluate(() => window.__pending)),
  dialogVisible: await page.getByRole('alertdialog').isVisible(),
};
await page.waitForTimeout(1500);
backToTokens.nameField = await page.getByRole('textbox', { name: '名前' }).inputValue();
answering = false;
backToTokens.appearedLabels = backToTokens.act?.appeared?.map((c) => c.label) ?? [];
save(`${String(++n).padStart(2, '0')}-back-to-tokens`, backToTokens);
console.log('back-to-tokens', JSON.stringify(backToTokens).slice(0, 300));

// 登録を解く前に手にしたツールで、トークンの画面に入ってから手順を送っても、手順ごとのパスの確かめで断る
await page.goto(`${base}/`);
await page.waitForFunction(() => window.__webmcp.size === 3);
await page.evaluate(() => {
  window.__heldAct = window.__webmcp.get('act');
});
await page.evaluate(() => window.next.router.push('/settings/tokens'));
await page.waitForURL(`${base}/settings/tokens`);
await page.waitForTimeout(500);
const heldTool = {
  toolsNow: await tools(),
  act: await timeout(
    page.evaluate(() =>
      window.__heldAct.execute({
        steps: [
          { ref: '名前', action: 'setValue', args: ['エージェントが作った'] },
          { ref: '発行する', action: 'press' },
        ],
      }),
    ),
  ),
};
await page.waitForTimeout(1500);
heldTool.nameField = await page.getByRole('textbox', { name: '名前' }).inputValue();
save(`${String(++n).padStart(2, '0')}-held-tool-on-tokens`, heldTool);
console.log('held-tool-on-tokens', JSON.stringify(heldTool).slice(0, 300));

save('console-errors', errors);
console.log('console errors', errors.length);
clearInterval(human);
await browser.close();
