// 拡張の画面。開いているサイトで使うかと、ふだん頼む AI を選び、連携プログラムにつながるかを見せる
import { askHost } from './host.js';
import { isSite, patternOf } from './sender.js';

const { locale } = await (await fetch('config.json')).json();
/** 言語は、ZIP を作った画面と同じにする */
const say = (ja, en) => (locale === 'ja' ? ja : en);
const at = (id) => document.getElementById(id);

const NAMES = { claude_code: 'Claude Code', codex: 'Codex CLI', copilot: 'GitHub Copilot CLI' };
const TROUBLES = {
  host_missing: say(
    '連携プログラムが見つかりません。ダウンロードした ZIP を展開し、そのフォルダーで node install.mjs を実行してください。',
    "The companion program isn't installed. Unzip the file you downloaded and run node install.mjs in that folder.",
  ),
  host_outdated: say(
    '拡張機能と連携プログラムのバージョンが合いません。新しい ZIP で node install.mjs を実行し、拡張機能の一覧でこの拡張機能を更新してください。',
    "The extension and the companion program don't match. Run node install.mjs from the latest ZIP, then reload this extension from the extensions page.",
  ),
  origin_refused: say(
    'このサイトは連携プログラムに登録されていません。このサイトからダウンロードした ZIP で、node install.mjs を実行してください。',
    "This site isn't registered with the companion program. Run node install.mjs from the ZIP you downloaded from this site.",
  ),
  host_failed: say(
    '連携プログラムが応答しませんでした。node install.mjs をもう一度実行してください。',
    "The companion program didn't respond. Run node install.mjs again.",
  ),
};

/** ふだん頼む AI の選択。入っている CLI だけを並べる */
async function choose(agents) {
  const installed = agents.filter((agent) => agent.installed).map(({ agent }) => agent);
  if (installed.length === 0) {
    at('status').textContent = say(
      'Claude Code・Codex CLI・GitHub Copilot CLI のどれも見つかりません。どれかをインストールしてログインし、node install.mjs をもう一度実行してください。',
      "Couldn't find Claude Code, Codex CLI, or GitHub Copilot CLI. Install one, sign in, and run node install.mjs again.",
    );
    return;
  }
  at('status').textContent = say(
    '連携プログラムに接続しました',
    'Connected to the companion program',
  );
  const { preferred } = await chrome.storage.local.get('preferred');
  const select = at('preferred');
  select.replaceChildren(
    ...installed.map((agent) => new Option(NAMES[agent], agent, false, agent === preferred)),
  );
  select.onchange = () => chrome.storage.local.set({ preferred: select.value });
  at('choice').hidden = false;
}

async function show(origin) {
  const site = { origins: [patternOf(origin)] };
  const used = await chrome.permissions.contains(site);
  const toggle = at('toggle');
  at('site').textContent = used
    ? say(`${origin} で使っています。`, `On for ${origin}.`)
    : say(`${origin} では使っていません。`, `Off for ${origin}.`);
  toggle.textContent = used
    ? say('このサイトで使わない', 'Turn off for this site')
    : say('このサイトで使う', 'Turn on for this site');
  toggle.hidden = false;
  toggle.onclick = async () => {
    await (used ? chrome.permissions.remove(site) : chrome.permissions.request(site));
    await show(origin);
  };
  at('choice').hidden = true;
  at('status').textContent = '';
  if (!used) return;
  const answer = await askHost(origin, { type: 'agents' });
  if (answer.ok) await choose(answer.agents);
  else at('status').textContent = TROUBLES[answer.trouble];
}

document.documentElement.lang = say('ja', 'en');
at('title').textContent = say('knowledge の AI レビュー', 'AI review for knowledge');
at('label').textContent = say('ふだん使う AI', 'Default AI');
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const origin = tab?.url && URL.canParse(tab.url) ? new URL(tab.url).origin : null;
if (isSite(origin)) await show(origin);
else {
  at('site').textContent = say(
    'knowledge を開いているタブで、もう一度この画面を開いてください。',
    'Open knowledge in this tab, then open this panel again.',
  );
}
