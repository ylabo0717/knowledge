import {
  attachmentChunks,
  EMBEDDING_DOCUMENT_PREFIX,
  embeddingChunks,
  embeddingGeneration,
  type InitialBuildState,
  initialBuildState,
  nextAttachmentEmbeddingAt,
  nextEmbeddingAt,
} from '../domain/embedding.js';
import { failureReason } from '../domain/failure.js';
import { composedNote } from '../domain/search.js';
import type {
  AttachmentSemanticChunk,
  Clock,
  Embedder,
  FailedEmbedding,
  NoteRepository,
  SemanticIndex,
} from '../ports/index.js';
import type { Stoppable } from './stoppable.js';

/** 意味検索の埋め込みを作る操作が使う接続口。ノートの中身は、ノートのモジュールの公開している口（NoteRepository）から読む */
export interface EmbeddingDeps {
  notes: Pick<NoteRepository, 'findById'>;
  semantic: SemanticIndex;
  embedder: Embedder;
  clock: Clock;
}

/** 埋め込みを作る推論サーバーの設定。作っている間に管理画面で変えられる */
export interface EmbeddingSource {
  /** 推論サーバーのモデルが設定と違えば投げる（違うモデルのベクトルを、設定のモデルの世代に混ぜない） */
  checkModel(): Promise<void>;
  /** いまも同じ推論サーバーとモデルを使う設定か。変わっていたら、前のサーバーにノートの文を送らない */
  isCurrent(): Promise<boolean>;
}

/** 設定の変わらない推論サーバーで作るなら省く */
interface FromSource {
  source?: EmbeddingSource;
}

/** 1 回のジョブで埋め込みを作るノートの数。予約が残れば次の回（1 分後）に続ける */
export const EMBEDDING_BATCH = 50;

/**
 * 1 回のジョブで、次のノートに取りかかってよい時間（分）。失敗するノートは推論の時間の上限まで待つことがあるので、数だけでなく時間でも
 * 区切り、ジョブの時間の上限（apps/worker/src/register-job.ts）までに終える
 */
const EMBEDDING_RUN_MINUTES = 10;

/** 1 度に埋め込みを頼む、ノートの節の数。この数ごとに、止めるよう頼まれたかを確かめる */
export const EMBEDDING_REQUEST_CHUNKS = 32;

/** 推論サーバーが動いているかを確かめる短い入力 */
const PROBE = `${EMBEDDING_DOCUMENT_PREFIX}確認`;

/** 作り終える前にプロセスが止まったことを表す、失敗の分類 */
const INTERRUPTED = 'INTERRUPTED';

/** 1 回のジョブの結果 */
export interface EmbeddingRun {
  /** 埋め込みを作り終えて、予約を消したノートの数 */
  embedded: number;
  /** 埋め込みの失敗を記録したノート。作っているあいだに予約し直したものは入らない */
  failed: FailedEmbedding[];
  /** いまのモデルの世代の初期構築の状態。作り終えていれば ready */
  state: InitialBuildState;
}

/**
 * 予約したノートの埋め込みを作る（ジョブ処理が 1 分ごとに呼ぶ）。
 * 埋め込みはいまの Embedder のモデルの世代で作る。世代の記録がなければ記録して、全文検索の索引にあるノートをすべて予約する
 * （既存のノートの一括構築と、モデルを変えたときの作り直し）。まだ作り終えていない世代は、初期構築を終えてよければ
 * （initialBuildState）作り終えたと記録し、ほかの世代の節を消す（世代の切り替え）。
 * ノートはイベントの中身ではなく、いまの状態を読み直して作る。失敗したら短い入力で推論サーバーを 1 回試し、
 * - それも失敗すれば推論サーバー全体の停止とみなし、失敗に数えずに予約を後ろに回してこの回をやめ、エラーを投げる
 *   （続けても同じく失敗するので、時間の上限を何度も待たない）
 * - 通ればそのノートだけの失敗として数え、間をあけて試し直す（続けて失敗したら隔離する）。ほかのノートは作り続ける
 *
 * 取りかかる前に印を付ける。メモリー不足などでプロセスごと止まると、エラーを受け取って数えることができず、起動のたびに同じノートで
 * 止まり続けるため。印が残っているノートは、次の回が失敗 1 回と数える。ふつうの終了では、長いノートも途中でやめて印を消す
 *
 * 推論サーバーのモデルが設定と違えば、何も送らず、世代も作り始めずにエラーを投げる。作っている間に設定が変わったら、そこでこの回を終える（次の回に
 * 新しい設定で続ける。前の設定の世代は作り終えたと記録しない）
 */
export async function embedPendingNotes(
  deps: EmbeddingDeps & Stoppable & FromSource,
): Promise<EmbeddingRun> {
  const startedAt = deps.clock.now();
  const deadline = startedAt.getTime() + EMBEDDING_RUN_MINUTES * 60_000;
  const generation = embeddingGeneration(deps.embedder.model);
  // 世代を作り始めると、ほかの世代は作り直しになる。モデルの打ち間違いで、使える索引を捨てないよう先に確かめる
  await deps.source?.checkModel();
  const { builtAt } = await deps.semantic.beginGeneration(generation, startedAt);
  const run: EmbeddingRun = { embedded: 0, failed: [], state: 'ready' };
  const pending = await deps.semantic.pending(EMBEDDING_BATCH, startedAt);
  for (const reservation of pending) {
    if (deps.stopping?.aborted || deps.clock.now().getTime() >= deadline) break;
    if ((await deps.source?.isCurrent()) === false) return run;
    const fail = async (reason: string) => {
      const now = deps.clock.now();
      const attempts = reservation.attempts + 1;
      const failure = { attempts, reason, nextAttemptAt: nextEmbeddingAt(attempts, now) };
      if (await deps.semantic.fail(reservation, failure, now)) {
        run.failed.push({ noteId: reservation.noteId, ...failure });
      }
    };
    if (reservation.interrupted) {
      await fail(INTERRUPTED);
      continue;
    }
    await deps.semantic.begin(reservation);
    let finished: boolean;
    try {
      finished = await embedNote(deps, generation.id, reservation.noteId);
    } catch (error) {
      if (!(await inferenceWorks(deps.embedder))) {
        await deps.semantic.postpone(reservation);
        throw error;
      }
      await fail(failureReason(error));
      continue;
    }
    if (!finished) {
      await deps.semantic.postpone(reservation);
      break;
    }
    await deps.semantic.release(reservation);
    run.embedded++;
  }
  if (builtAt === null && (await deps.source?.isCurrent()) !== false) {
    run.state = initialBuildState(await deps.semantic.initialBuild());
    if (run.state === 'ready') {
      await deps.semantic.finishGeneration(generation.id, deps.clock.now());
    }
  }
  return run;
}

/** 1 回のジョブでの、添付ファイルの埋め込みの結果 */
export interface AttachmentEmbeddingRun {
  /** 埋め込みを作り終えた添付ファイルの数 */
  embedded: number;
  /** 埋め込みに失敗した添付ファイル。nextAttemptAt に試し直す */
  failed: { attachmentId: string; attempts: number; reason: string; nextAttemptAt: Date }[];
}

/**
 * 公開中のノートに付いた添付ファイルの文字を節に分けて埋め込む（ジョブ処理が 1 分ごとに呼ぶ）。
 * いまの世代のノートを作り終えてから始める（世代の切り替えを、数の多い添付ファイルの節で待たせない）。
 * 節は 1 つずつ推論サーバーに送る。まとめて送ると、同じサーバーを使う検索語の埋め込みが、まとまりが終わるまで待って時間の上限を過ぎるため。
 * 失敗したら、ノートと同じく短い入力で推論サーバーの停止と分け、停止ならその回をやめる（回数に数えない）。
 * 取りかかる前に印を付け、残っていれば失敗と数えるのも、ノートと同じ（プロセスごと止まったファイルが、いつも最初に選ばれ続けないようにする）。
 * 1 件に時間がかかるので、設定が変わったかと、止めるよう頼まれたかは節ごとに確かめる
 */
export async function embedPendingAttachments({
  semantic,
  embedder,
  clock,
  stopping,
  source,
}: Pick<EmbeddingDeps, 'semantic' | 'embedder' | 'clock'> &
  Stoppable &
  FromSource): Promise<AttachmentEmbeddingRun> {
  const deadline = clock.now().getTime() + EMBEDDING_RUN_MINUTES * 60_000;
  const generation = embeddingGeneration(embedder.model).id;
  const run: AttachmentEmbeddingRun = { embedded: 0, failed: [] };
  let checked = false;
  while (!stopping?.aborted && clock.now().getTime() < deadline) {
    // 新しいモデルのジョブ処理が途中でこの世代を消すと、書けないのに同じファイルが残り続けるので、毎回確かめる
    if ((await semantic.generationBuiltAt(generation)) === null) break;
    const pending = await semantic.pendingAttachment(generation, clock.now());
    if (pending === null) break;
    const { attachmentId } = pending;
    if (!checked) await source?.checkModel();
    checked = true;
    const fail = async (reason: string) => {
      const attempts = pending.attempts + 1;
      const nextAttemptAt = nextAttachmentEmbeddingAt(attempts, clock.now());
      const failure = { attempts, reason, nextAttemptAt };
      await semantic.failAttachment(attachmentId, generation, failure);
      run.failed.push({ attachmentId, ...failure });
    };
    if (pending.interrupted) {
      await fail(INTERRUPTED);
      continue;
    }
    await semantic.beginAttachment(attachmentId, generation);
    try {
      const chunks: AttachmentSemanticChunk[] = [];
      for (const { text, ...chunk } of attachmentChunks(pending)) {
        if (stopping?.aborted || (await source?.isCurrent()) === false) {
          await semantic.postponeAttachment(attachmentId, generation);
          return run;
        }
        const [embedding] = await embedder.embed([text]);
        if (embedding === undefined) throw new Error('埋め込みが返らなかった');
        chunks.push({ ...chunk, embedding });
      }
      await semantic.replaceAttachment(attachmentId, generation, chunks, clock.now());
      run.embedded++;
    } catch (error) {
      if (!(await inferenceWorks(embedder))) {
        await semantic.postponeAttachment(attachmentId, generation);
        throw error;
      }
      await fail(failureReason(error));
    }
  }
  return run;
}

/** 推論サーバーが、短い入力を埋め込めるか */
async function inferenceWorks(embedder: Embedder): Promise<boolean> {
  try {
    await embedder.embed([PROBE]);
    return true;
  } catch {
    return false;
  }
}

/**
 * ノートの節を、いまの公開中の版で作り直す。公開中の版がない（まだ公開していない・ゴミ箱にある・消えた）なら、どの世代の節も外す。
 * 書き込む直前に読み直し、埋め込むあいだに公開し直したかゴミ箱に移したなら書かない（古い版を書き戻さない）。
 * そのときはノートのモジュールが出したイベントで予約し直すので、次の回にいまの状態で作る。
 * 長いノートは、プロセスを止めるまでの待ち時間（apps/worker の register-job.ts）では終わらないことがあるので、止めるよう頼まれたら途中でやめて
 * false を返す（何も書かない）
 */
async function embedNote(
  deps: EmbeddingDeps & Stoppable,
  generation: string,
  noteId: string,
): Promise<boolean> {
  const note = await deps.notes.findById(noteId);
  if (note === null || note.deletedAt !== null) {
    await deps.semantic.remove(noteId);
    return true;
  }
  // 節の位置は、全文検索の索引に入れた本文（reindexNote と同じ形）での位置にする
  const chunks = embeddingChunks(composedNote(note));
  const vectors: number[][] = [];
  for (let i = 0; i < chunks.length; i += EMBEDDING_REQUEST_CHUNKS) {
    if (i > 0 && deps.stopping?.aborted) return false;
    const texts = chunks.slice(i, i + EMBEDDING_REQUEST_CHUNKS).map((c) => c.text);
    vectors.push(...(await deps.embedder.embed(texts)));
  }
  const latest = await deps.notes.findById(noteId);
  if (latest === null || latest.deletedAt !== null || latest.revision !== note.revision) {
    return true;
  }
  await deps.semantic.replace({
    noteId,
    revision: note.revision,
    generation,
    chunks: chunks.map(({ text: _text, ...chunk }, i) => {
      const embedding = vectors[i];
      // Embedder は入力の数だけ返すと約束している。破られたら、空のベクトルを書かずに失敗にする
      if (embedding === undefined) throw new Error('埋め込みの数が節の数と合わない');
      return { ...chunk, embedding };
    }),
  });
  return true;
}
