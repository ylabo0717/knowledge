import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import {
  attachmentIdsIn,
  type MarkdownRenderer,
  type NoteLink,
  type RenderedMarkdown,
  type RenderOptions,
  type RenderResolvers,
  type TextBlock,
} from '@knowledge/core';
import { type AttachmentLink, linkRefsIn, mentionHandlesIn } from '@knowledge/markdown';
import { discardWorker } from '../discard-worker.js';
import { FairTurns } from '../fair-turns.js';
import { realTimers, type Timers } from '../timers.js';

/**
 * 1 回の変換の時間の上限。変換は本文の形によって長さの 2 乗で遅くなる（見出しや段落の区切りがある 800 KB で約 5 秒、
 * 区切りなしで強調の続く 200 KB で約 6 秒）。本文の長さは、要求の上限（1 MiB）のほかには制限しないので、時間で止める
 */
const RENDER_TIMEOUT_MS = 60_000;

/**
 * 1 本のスレッドが使ってよいヒープ（MB）。変換の途中の木は HTML の何十倍もの大きさになり、本文の形によっては（1 MB の 1 つの数式など）、
 * HTML_MAX_LENGTH で断る前に数 GB に膨らむ。Node の既定の上限はサーバーのメモリーの量で変わるので、決めた値で止める。
 * 1.5 GB では、いまの長さの上限（1 MiB）に近い表のノートまで断るので、それを通す 2 GB にする（1 文字だけのセルが 10 列並ぶ表などは断る）。
 * API のスレッドは公開などの 4 本と自分のノートの書き出しの 1 本までなので、合わせて 10 GB ほどまで使いうる。Node の起動に --max-old-space-size を付けると、スレッドにもその値が使われ、この上限は効かない
 */
const MAX_HEAP_MB = 2048;

/**
 * Markdown を worker スレッドで変換する（中身は render-worker.ts）。
 * 変換（remark）は本文によって長くかかるので、API のイベントループでは動かさない。
 * スレッドは threads 本まで作り、1 本で 1 件ずつ変換する。1 人が重い本文をいくつも送っても、ほかの人の保存やプレビューを待たせないよう、
 * 1 人では 1 本を残して使い、待っている人には 1 人ずつ順に渡す（FairTurns）。1 人が重いプレビューを待つ間にも、その人が公開やコメントをできるよう、
 * 既定では 3 本以上にする。
 * 上限はスレッドを受け取ってから数え、超えたらスレッドを止めて捨て、変換しきれなかったと null を返す。
 * ヒープの上限（MAX_HEAP_MB）を超えたとき、入れ子が深すぎてスタックがあふれたとき、HTML が大きくなりすぎたとき
 * （@knowledge/markdown の HTML_MAX_LENGTH）も同じ
 */
export class WorkerMarkdownRenderer implements MarkdownRenderer {
  private readonly timeoutMs: number;
  private readonly maxHeapMb: number;
  private readonly timers: Timers;
  private readonly workerUrl: URL;
  /** 読み込み終えて、変換を待っているスレッド。順番が来たときに空なら作るので、合わせて threads 本を超えない */
  private readonly idle: Worker[] = [];
  private readonly turns: FairTurns<string | null>;

  constructor({
    timeoutMs = RENDER_TIMEOUT_MS,
    maxHeapMb = MAX_HEAP_MB,
    threads = Math.min(4, Math.max(3, availableParallelism() - 1)),
    timers = realTimers,
    workerUrl = new URL('./render-worker.ts', import.meta.url),
  }: {
    timeoutMs?: number;
    maxHeapMb?: number;
    threads?: number;
    /** テストが時間の上限を手で進めるときに差し替える */
    timers?: Timers;
    /** テストが変換の代わりのスレッド（testing/blocking-worker.ts）を使うときに差し替える */
    workerUrl?: URL;
  } = {}) {
    this.timeoutMs = timeoutMs;
    this.maxHeapMb = maxHeapMb;
    this.turns = new FairTurns(threads, Math.max(1, threads - 1));
    this.timers = timers;
    this.workerUrl = workerUrl;
  }

  async render(
    markdown: string,
    resolve: RenderResolvers,
    options: RenderOptions = {},
  ): Promise<RenderedMarkdown | null> {
    // リンク先のノート・呼んだ人・ファイルの種類と縦横は、スレッドを受け取る前に探す（DB を待つあいだ、スレッドをほかの変換に使える）
    const refs = linkRefsIn(markdown);
    const previous = refs.some((r) => r.kind === 'title') ? await resolve.previous?.() : null;
    const pinned = previous?.body.includes('[[')
      ? await this.run<Map<string, string | null>>(resolve.requestedBy, {
          body: previous.body,
          renderedHtml: previous.renderedHtml,
        })
      : new Map<string, string | null>();
    if (pinned === null) return null;
    const queries = refs.map((ref) => {
      const id = ref.kind === 'title' ? pinned.get(ref.title) : null;
      return id ? { kind: 'id' as const, id } : ref;
    });
    const handles = mentionHandlesIn(markdown);
    const ids = attachmentIdsIn(markdown);
    const [resolved, people, files] = await Promise.all([
      refs.length === 0 ? [] : resolve.links(queries),
      handles.length === 0 ? [] : resolve.mentions(handles),
      ids.length === 0 ? [] : resolve.files(ids),
    ]);
    const targets = resolved.map((link, i): NoteLink => {
      const ref = refs[i];
      if (ref?.kind !== 'title' || !pinned.has(ref.title)) return link;
      return pinned.get(ref.title) && link.targetId
        ? { ...ref, targetId: link.targetId }
        : { ...ref, targetId: null, unresolved: 'unavailable' };
    });
    return this.run<RenderedMarkdown>(resolve.requestedBy, {
      markdown,
      targets,
      people,
      files,
      idPrefix: options.idPrefix,
    });
  }

  attachmentLinks(markdown: string, origin: string, requestedBy: string) {
    return this.run<AttachmentLink[]>(requestedBy, { markdown, origin });
  }

  textBlocks(markdown: string, requestedBy: string): Promise<TextBlock[] | null> {
    return this.run<TextBlock[]>(requestedBy, { blocksOf: markdown });
  }

  private run<T>(requestedBy: string | null, request: object): Promise<T | null> {
    return this.turns.run(requestedBy, async () =>
      this.runOn<T>(this.idle.pop() ?? (await spawn(this.workerUrl, this.maxHeapMb)), request),
    );
  }

  private runOn<T>(worker: Worker, request: object): Promise<T | null> {
    worker.ref();
    return new Promise<T | null>((resolve, reject) => {
      const done = () => {
        this.timers.clearTimeout(timer);
        worker.off('message', onMessage);
        worker.off('error', onError);
      };
      const onMessage = (rendered: T | null) => {
        done();
        // 待っていないあいだは、スレッドがプロセスの終了を止めない
        worker.unref();
        this.idle.push(worker);
        resolve(rendered);
      };
      const onError = (error: Error) => {
        done();
        discardWorker(worker);
        if (isStackOverflow(error) || isHeapExhausted(error)) resolve(null);
        else reject(error);
      };
      const timer = this.timers.setTimeout(() => {
        done();
        // 走っている変換は途中で止められないので、スレッドごと捨てる
        discardWorker(worker);
        resolve(null);
      }, this.timeoutMs);
      worker.on('message', onMessage);
      worker.on('error', onError);
      worker.postMessage(request);
    });
  }

  /** スレッドをすべて止める。テストの後片付けに使う（待っていないスレッドはプロセスの終了を止めない） */
  async close(): Promise<void> {
    await Promise.all(this.idle.splice(0).map((worker) => worker.terminate()));
  }
}

/**
 * 呼び出しのスタックがあふれた誤りか。変換は木を再帰でたどるので、引用を 1 万段ほど重ねた本文で起きる。
 * 時間切れと同じく本文のせいなので、想定外の失敗にしない
 */
const isStackOverflow = (error: Error): boolean =>
  error instanceof RangeError && error.message === 'Maximum call stack size exceeded';

/** スレッドがヒープの上限を使い切って止まった誤りか。これも本文のせいなので、想定外の失敗にしない */
const isHeapExhausted = (error: Error): boolean =>
  'code' in error && error.code === 'ERR_WORKER_OUT_OF_MEMORY';

/** スレッドを作り、変換の処理を読み込み終えるのを待つ */
function spawn(url: URL, maxOldGenerationSizeMb: number): Promise<Worker> {
  const worker = new Worker(url, { resourceLimits: { maxOldGenerationSizeMb } });
  return new Promise<Worker>((resolve, reject) => {
    worker.once('message', () => {
      worker.off('error', reject);
      resolve(worker);
    });
    worker.once('error', reject);
  });
}
