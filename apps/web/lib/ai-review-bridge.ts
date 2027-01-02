import { reviewAgent } from '@knowledge/contract';
import { z } from 'zod';

/**
 * 画面から、利用者のブラウザーに入れた拡張機能（public/ai-review/extension）に頼む口。
 * 拡張の content.js と postMessage でやりとりする。拡張はさらに、利用者の PC の連携プログラムに渡す。
 * 利用者が入れた拡張は画面より古いことがあるので、形を変えるときは、前の形も受けられるようにするか、protocol を上げる
 */

/**
 * 頼みを果たせないわけ。
 * - host_missing: 連携プログラムがない
 * - host_outdated: 拡張と連携プログラムの版が合わない
 * - origin_refused: このサイトは、拡張で許していないか、連携プログラムに登録していない
 * - host_failed: 連携プログラムが、結果を knowledge に届けられずに終わった
 */
const refused = z.object({
  ok: z.literal(false),
  trouble: z.enum(['host_missing', 'host_outdated', 'origin_refused', 'host_failed']),
});

/** 頼みごとの、答えの形と、答えを待つ時間。時間が過ぎたら、拡張がないとみなす */
const ASKS = {
  /** このサイトで使える拡張があるか */
  hello: {
    answer: z.union([z.object({ ok: z.literal(true), protocol: z.number() }), refused]),
    // 止まっていた拡張が起きるのを待つ
    limit: 3_000,
  },
  /** 連携プログラムにつながるかと、どの CLI があるか。preferred は、拡張の画面で選んだもの */
  agents: {
    answer: z.union([
      z.object({
        ok: z.literal(true),
        agents: z.array(z.object({ agent: reviewAgent, installed: z.boolean() })),
        preferred: reviewAgent.nullable(),
      }),
      refused,
    ]),
    limit: 15_000,
  },
  /** レビュー。ok は、結果か失敗を knowledge に届けて終わったこと。どうなったかは、依頼を読み直して知る */
  review: {
    answer: z.union([z.object({ ok: z.literal(true) }), refused]),
    // 依頼の期限と同じ。これより後に届く答えには、もう意味がない
    limit: 15 * 60_000,
  },
  /** 動いているレビューの CLI を止める。依頼の取り消しは、knowledge に別に頼む */
  stop: {
    answer: z.union([z.object({ ok: z.literal(true) }), refused]),
    limit: 3_000,
  },
};

export type ReviewTrouble = z.infer<typeof refused>['trouble'];

type Ask =
  | { type: 'hello' }
  | { type: 'agents' }
  | { type: 'review'; reviewId: string; secret: string }
  | { type: 'stop'; reviewId: string };
type Answer<T extends Ask['type']> = z.infer<(typeof ASKS)[T]['answer']>;

/** 届いた知らせの中身。この画面の中からでなければ undefined */
const received = ({ source, origin, data }: MessageEvent) =>
  // ページの中の枠（投稿された HTML など）も、ここに送れる
  source === window && origin === location.origin && data?.knowledge === 'ai-review'
    ? data
    : undefined;

/** 拡張がこのページに入るたびに run を呼ぶ。返す関数で、聞くのをやめる */
export function onExtensionReady(run: () => void): () => void {
  const listen = (event: MessageEvent) => {
    if (received(event)?.ready === true) run();
  };
  addEventListener('message', listen);
  return () => removeEventListener('message', listen);
}

/** 答えと頼みを結ぶ番号。ページの中で重ならなければよい */
let asked = 0;

/** 拡張に頼む。拡張がないか、このサイトで使うことを許していなければ、だれも答えないので null。signal で、待つのをやめる */
export function askExtension<A extends Ask>(
  ask: A,
  signal?: AbortSignal,
): Promise<Answer<A['type']> | null> {
  asked += 1;
  const id = asked;
  const { answer, limit } = ASKS[ask.type];
  return new Promise((resolve) => {
    const settle = (value: Answer<A['type']> | null) => {
      clearTimeout(timer);
      removeEventListener('message', listen);
      resolve(value);
    };
    const listen = (event: MessageEvent) => {
      const data = received(event);
      if (data?.id !== id) return;
      // 自分の頼みも、ここに届く。答えの形をしたものだけを受け取る
      const { success, data: given } = answer.safeParse(data.answer);
      if (success) settle(given as Answer<A['type']>);
    };
    const timer = setTimeout(() => settle(null), limit);
    addEventListener('message', listen);
    signal?.addEventListener('abort', () => settle(null));
    postMessage({ knowledge: 'ai-review', id, ask }, location.origin);
  });
}
