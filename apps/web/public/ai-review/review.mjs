// 拡張から受けた 1 件に答える。レビューなら、原稿を knowledge から受け取り、CLI に読ませ、結果を knowledge に届ける。
// 原稿・指示・秘密の値・CLI の出力は、標準エラーにもファイルにも書かない（拡張への答えにも入れない）
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { AGENTS, promptFor } from './agents.mjs';
import { find, run } from './cli.mjs';

/** 拡張との約束の版。形を変えたら、extension/host.js と一緒に上げる */
const PROTOCOL = 1;
/** knowledge に届かなかったときに、もう一度送る回数。待った結果を、一時の切断で捨てない */
const ATTEMPTS = 3;

const trouble = (kind) => ({ ok: false, trouble: kind });

/** 入れたときに登録した knowledge か。暗号化しない HTTP では、秘密の値と原稿が途中で読めるので、手元で動かすものだけを通す */
function allowed(origin, origins) {
  if (!origins.includes(origin) || !URL.canParse(origin)) return false;
  const { protocol, hostname } = new URL(origin);
  return (
    protocol === 'https:' ||
    (protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname))
  );
}

/** 原稿を CLI に読ませた結果。CLI の失敗はすべて、書き手に見せる種類にする */
async function ask({ agent, ...manuscript }, signal) {
  const adapter = AGENTS[agent];
  const cli = adapter && find(adapter.command);
  if (!cli) return { kind: 'failed', failure: 'cli_not_found' };
  // 空のフォルダーで動かし、利用者のファイルを作業の対象にしない
  const folder = await mkdtemp(join(tmpdir(), 'knowledge-ai-review-'));
  try {
    const start = (args, env, input) =>
      run({ ...cli, args: [...cli.args, ...args] }, { cwd: folder, env, signal, input });
    const { args, env } = await adapter.prepare({
      folder,
      run: async (...given) => (await start(...given)).stdout,
    });
    return adapter.read(await start(args, env, promptFor(manuscript, randomUUID())));
  } catch {
    const timedOut = signal.reason?.name === 'TimeoutError';
    return { kind: 'failed', failure: timedOut ? 'timed_out' : 'failed' };
  } finally {
    // 止めた CLI がまだ書いていることがある。消せなくても、結果は届ける
    await rm(folder, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  }
}

async function review(origin, { reviewId, secret }, signal) {
  const call = (path, result) =>
    fetch(`${origin}/api/v1/reviews/${reviewId}/${path}`, {
      method: result ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: result && JSON.stringify(result),
      // ほかの所へ送り直すと、秘密の値と結果を知らない相手に見せることになる
      redirect: 'manual',
    });
  const deliver = async (result) => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        // 応答だけが届かずに送り直しても、knowledge は先の結果を変えない
        return await call('result', result);
      } catch (error) {
        if (attempt === ATTEMPTS) throw error;
        await sleep(1000);
      }
    }
  };
  // 取り消したか期限が切れた依頼。どうなったかは knowledge が知っているので、画面には「済んだ」と答えて読み直してもらう
  const settled = ({ ok, status }) =>
    ok || status === 409 ? { ok: true } : trouble('host_failed');

  const given = await call('manuscript');
  if (!given.ok) return settled(given);
  const answer = await deliver(await ask(await given.json(), signal));
  // knowledge が形を断った結果。断られたままにすると、依頼が期限まで終わらない
  if (answer.status === 400) {
    return settled(await deliver({ kind: 'failed', failure: 'invalid_output' }));
  }
  return settled(answer);
}

/** 拡張から受けた 1 件への答え。config は install.mjs が書いたもの。signal で止めると、CLI を止めて失敗を届ける */
export async function answer({ protocol, origin, ask: asked }, { origins }, signal) {
  if (protocol !== PROTOCOL) return trouble('host_outdated');
  if (!allowed(origin, origins)) return trouble('origin_refused');
  if (asked?.type === 'agents') {
    return {
      ok: true,
      agents: Object.entries(AGENTS).map(([agent, { command }]) => ({
        agent,
        installed: find(command) !== null,
      })),
    };
  }
  // URL とヘッダーに入れる前に形を確かめる。違う文字が混じると、別の口を呼んだり、fetch が値を入れた例外を投げたりする
  if (
    asked?.type === 'review' &&
    /^[\w-]{1,64}$/.test(asked.reviewId) &&
    /^[\x21-\x7e]+$/.test(asked.secret)
  ) {
    return review(origin, asked, signal).catch(() => trouble('host_failed'));
  }
  return trouble('host_failed');
}
