import { globSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { contract } from '@knowledge/contract';
import { getContractRouter, isContractProcedure } from '@orpc/contract';
import { expect, it } from 'vitest';
import { exposesToAgents } from '../lib/agent-tools';

/**
 * ノートの本文は他人が書いたもので、読んだ AI エージェントが、仕込まれた指示に乗せられうる。
 * 他人に見えるものや管理の設定を変える操作には、人に確かめる印（data-agent-confirm）を付ける。
 * ここに並べるのは、印のないファイルが使う書き込みの手続きと、印の要らない理由。書き込みを足したときは、印を付けるか、ここに書く。
 * 印のあるファイルに、印のない書き込みを足しても見つけられない
 */
const WITHOUT_CONFIRM: Record<string, { writes: string[]; why: string }> = {
  'app/bookmarks/bookmark-review.tsx': {
    writes: ['notes.reviewBookmark'],
    why: '自分のブックマークの確認版だけを変える',
  },
  'app/bookmark-button.tsx': {
    writes: ['browserApi'],
    why: '自分のブックマークだけが変わる',
  },
  'app/login/link/login-link-form.tsx': {
    writes: ['auth.loginWithLink'],
    why: 'ログインする前の画面',
  },
  'app/login/login-form.tsx': {
    writes: ['auth.login', 'auth.requestCode'],
    why: 'ログインする前の画面',
  },
  'app/me/notes/pin-button.tsx': {
    writes: ['notes.pin', 'notes.unpin'],
    why: '自分の一覧の並びだけが変わる',
  },
  'app/read-all-unread.tsx': {
    writes: ['me.readBatches.create', 'me.readBatches.delete'],
    why: '自分の未読だけが変わり、元に戻せる',
  },
  'app/notes/[id]/reading-body.tsx': {
    writes: ['notes.titleCandidates'],
    why: '題を送って読める候補を取得するだけで、閲覧も記録しない',
  },
  'app/notes/[id]/revisions/[number]/restore-button.tsx': {
    writes: ['revisions.restore'],
    why: '戻す先は、公開していない下書き',
  },
  'app/notes/markdown-editor.tsx': {
    writes: ['attachments.upload', 'browserApi'],
    why: '上げた添付ファイルは、書いた文を公開するか送るまで、人に見えない',
  },
  'app/notes/[id]/duplicate-note-button.tsx': {
    writes: ['notes.duplicate'],
    why: '複製は、公開していない下書き',
  },
  'app/notes/[id]/published-mentions.tsx': {
    writes: ['preview'],
    why: '公開中の本文で呼んだ人を調べるだけで、何も保存しない',
  },
  'app/notes/render-preview.ts': {
    writes: ['browserApi', 'preview'],
    why: 'プレビューは保存しない',
  },
  'app/notes/note-editor.tsx': {
    writes: [
      'notes.changeDraftRelations',
      'notes.create',
      'notes.publish',
      'notes.takeOver',
      'notes.update',
      'suggestions.apply',
    ],
    why: '下書きは人に見えない。修正提案の反映は note-suggestions、公開（公開範囲と読める人も一緒に変える）は publish-dialog、引き継ぎは being-edited が確かめる',
  },
  'app/notification-bell.tsx': {
    writes: ['notifications.seen'],
    why: '自分の通知を見たことにするだけ',
  },
  'app/requests/[id]/request-actions.tsx': {
    writes: ['auth.logout', 'operationRequests.approve', 'operationRequests.cancel'],
    why: '画面ごとエージェントから隠す',
  },
  'app/settings/editor-mode-form.tsx': {
    writes: ['me.update'],
    why: '自分の画面だけが変わる',
  },
  'app/settings/language-form.tsx': {
    writes: ['me.update'],
    why: '自分の画面とメールだけが変わる',
  },
  'app/settings/mail-form.tsx': {
    writes: ['me.update'],
    why: '自分に届くメールだけが変わる',
  },
  'app/settings/tokens/[tokenId]/revert/revert-writes.tsx': {
    writes: ['me.tokens.revert'],
    why: '画面ごとエージェントから隠す',
  },
  'app/settings/tokens/issue-token.tsx': {
    writes: ['me.tokens.create'],
    why: '画面ごとエージェントから隠す',
  },
  'app/settings/tokens/revoke-token-button.tsx': {
    writes: ['me.tokens.revoke'],
    why: '画面ごとエージェントから隠す',
  },
  'app/today-note-link.tsx': {
    writes: ['browserApi'],
    why: '今日のメモを探すだけ',
  },
  'lib/notification-reads.ts': {
    writes: ['notifications.read'],
    why: '自分の通知を既読にするだけ',
  },
  'lib/api.ts': {
    writes: ['browserApi'],
    why: '呼ぶ口を作るだけ',
  },
  'lib/comment-sender.ts': {
    writes: ['comments.create', 'comments.update'],
    why: '送るボタンのある comments.tsx が確かめる',
  },
  'lib/note-mutes.ts': {
    writes: ['browserApi'],
    why: '自分のトップと通知だけが変わる',
  },
  'lib/read-notes.ts': {
    writes: ['notes.recordView'],
    why: '読んだ記録だけを送る',
  },
  'lib/save-events.ts': {
    writes: [
      'notes.changeDraftRelations',
      'notes.create',
      'notes.publish',
      'notes.update',
      'suggestions.apply',
    ],
    why: 'note-editor.tsx の保存・公開・修正提案の反映を送る',
  },
  'lib/send-follow.ts': {
    writes: ['browserApi'],
    why: '自分に届く知らせとトップだけが変わる。フォローしたことは相手に見えない',
  },
  'lib/site-guide-seen.ts': {
    writes: ['me.update'],
    why: '自分のトップの案内のカードが消えるだけ',
  },
  'lib/usage-recorder.ts': {
    writes: ['recordUsage'],
    why: '使った記録だけを送る',
  },
  'app/use-logout.ts': {
    writes: ['auth.logout'],
    why: 'ログアウトのボタンは、どれもエージェントから隠す（hiddenFromAgents・data-agent-hidden）',
  },
};

/**
 * ファイルが使う、API の書き込みの手続き。browserApi をそのまま渡すか、手続きをまとめて変数に入れていて
 * どれを呼ぶか分からないときは、そこまでの名前を返し、書き込むとみなす
 */
function writesOf(source: string): string[] {
  const code = source.replaceAll(/^import [\s\S]*?;$|\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  const chains = [...code.matchAll(/\bbrowserApi\b(?:\s*\.\s*\w+)*/g)].map(([chain]) =>
    chain.replaceAll(/\s/g, ''),
  );
  const isGet = (chain: string) => {
    const procedure = getContractRouter(contract, chain.split('.').slice(1));
    return isContractProcedure(procedure) && procedure['~orpc'].route.method === 'GET';
  };
  return [...new Set(chains.filter((chain) => !isGet(chain)))]
    .map((chain) => chain.replace('browserApi.', ''))
    .toSorted();
}

/** 印を自分で付けているか、印の文を必ず受け取る部品を使っている */
const confirms = (source: string) =>
  /data-agent-confirm=|<(?:ConfirmChange|SettingsFrame|TrySettings)\b/.test(source);

const sources = globSync('{app,components,lib}/**/*.{ts,tsx}')
  .filter((path) => !/\.test\.|\/testing\//.test(path))
  .map((path) => ({ path, source: readFileSync(path, 'utf8') }));

it('API に書き込む画面は、AI エージェントが操作するときに人に確かめる。確かめないものは理由を書く', () => {
  const unconfirmed = sources.flatMap(({ path, source }) => {
    const writes = confirms(source) ? [] : writesOf(source);
    return writes.length === 0 ? [] : [[path, writes]];
  });
  expect(Object.fromEntries(unconfirmed)).toEqual(
    Object.fromEntries(Object.entries(WITHOUT_CONFIRM).map(([path, { writes }]) => [path, writes])),
  );
});

it('API トークンの画面と依頼を確かめる画面は、どれも画面ごとエージェントから隠す（秘密の値を受け取ると、画面を閉じたあとも使い続けられる。依頼は本人が確かめる）', () => {
  const pages = sources.filter(
    ({ path }) => path.endsWith('/page.tsx') && !exposesToAgents(dirname(path).replace('app', '')),
  );
  expect(pages.length).toBeGreaterThan(0);
  for (const { path, source } of pages) {
    const mains = [...source.matchAll(/<main\b[^>]*>/g)].map(([tag]) => tag);
    expect(mains, path).not.toEqual([]);
    for (const main of mains) expect(main, path).toContain('data-agent-hidden=""');
  }
});
