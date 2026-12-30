import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { Note } from '../domain/note.js';
import type { FailedEmbedding, SemanticIndex } from '../ports/index.js';
import { embedPendingAttachments, embedPendingNotes } from './embeddings.js';

/**
 * 1 回のジョブで、確かめるノートに起きること。crash はプロセスごと止まる（エラーも返らない）、fail はそのノートだけの失敗、
 * outage は推論サーバー全体の停止、republish は作っている途中の公開し直しのあとの失敗
 */
const STEPS = ['crash', 'fail', 'outage', 'republish'] as const;
type Step = (typeof STEPS)[number];

/** 隔離するまでの 5 回の失敗と、その前後まで */
const LENGTH = 6;
const sequences = (length: number): Step[][] =>
  length === 0 ? [[]] : sequences(length - 1).flatMap((rest) => STEPS.map((s) => [...rest, s]));

const model = { name: 'model', revision: '1', dimensions: 1 };
const start = new Date('2026-12-30T00:00:00Z').getTime();
/** 待ち時間（最長 8 分）が必ず過ぎる間隔 */
const RUN_INTERVAL_MS = 10 * 60_000;

const note = {
  id: 'n-1',
  title: '題',
  body: '本文',
  headings: [],
  revision: 1,
  deletedAt: null,
} as unknown as Note;

/** 予約 1 件だけを持つ索引。使わない操作は持たない */
function indexOf() {
  const stored: {
    ticket: number;
    failure: Omit<FailedEmbedding, 'noteId'> | null;
    inProgress: boolean;
  } = { ticket: 1, failure: null, inProgress: false };
  const semantic = {
    beginGeneration: async () => ({ builtAt: new Date(start) }),
    pending: async (_: number, now: Date) => {
      const { ticket, failure, inProgress } = stored;
      if (failure !== null && (failure.nextAttemptAt === null || failure.nextAttemptAt > now)) {
        return [];
      }
      return [
        {
          noteId: note.id,
          ticket,
          attempts: failure?.attempts ?? 0,
          interrupted: inProgress,
        },
      ];
    },
    begin: async () => {
      stored.inProgress = true;
    },
    fail: async (r, failure) => {
      if (r.ticket !== stored.ticket) return false;
      stored.failure = failure;
      stored.inProgress = false;
      return true;
    },
    postpone: async (r) => {
      if (r.ticket !== stored.ticket) return;
      stored.ticket++;
      stored.inProgress = false;
    },
    reserve: async () => {
      stored.ticket++;
      stored.failure = null;
      stored.inProgress = false;
    },
  } satisfies Partial<SemanticIndex>;
  return { stored, semantic: semantic as unknown as SemanticIndex };
}

async function play(steps: readonly Step[]) {
  const { stored, semantic } = indexOf();
  const results: { tried: boolean; attempts: number; quarantined: boolean; reported: number }[] =
    [];
  for (const [i, step] of steps.entries()) {
    const now = new Date(start + i * RUN_INTERVAL_MS);
    let tried = false;
    let reported = 0;
    await new Promise<void>((stop) => {
      const embed = async (texts: string[]): Promise<number[][]> => {
        const isNote = texts.some((text) => text.includes(note.body));
        if (!isNote) {
          if (step === 'outage') throw new Error('停止');
          return [[1]];
        }
        tried = true;
        if (step === 'crash') {
          stop();
          return new Promise(() => {});
        }
        if (step === 'republish') await semantic.reserve(note.id, now);
        throw new Error('失敗');
      };
      embedPendingNotes({
        notes: { findById: async () => note },
        semantic,
        embedder: { model, embed },
        clock: { now: () => now },
      }).then(
        ({ failed }) => {
          reported = failed.length;
          stop();
        },
        () => stop(),
      );
    });
    const { failure } = stored;
    results.push({
      tried,
      attempts: failure?.attempts ?? 0,
      quarantined: failure !== null && failure.nextAttemptAt === null,
      reported,
    });
  }
  return results;
}

oracleProperty({
  id: 'embedding-attempts',
  owns: ['src/usecases/embeddings.ts#embedPendingNotes'],
  law: {
    statement:
      'ノートの失敗は、エラーが返っても、プロセスごと止まっても（次の回に）1 回と数えて返し、続けて 5 回で隔離して試さない。推論サーバー全体の停止は数えず、公開し直せば 0 に戻る。',
    authority: 'embedPendingNotes のコメント、embeddings.test.ts の隔離と停止のテスト',
    limits: `${LENGTH} 回までのジョブの、${STEPS.length} 通りの起き方のすべての並び。待ち時間の長さは embedding.test.ts で確かめる。`,
  },
  histories: sequences(LENGTH).map((steps) => ({ steps })),
  label: ({ steps }) => steps.join(' → '),
  model: ({ steps }: { steps: Step[] }) => {
    let attempts = 0;
    let interrupted = false;
    return steps.map((step) => {
      const tried = !interrupted && attempts < 5;
      const counted = interrupted || (tried && step === 'fail');
      if (counted) attempts++;
      if (tried && step === 'republish') attempts = 0;
      interrupted = tried && step === 'crash';
      return { tried, attempts, quarantined: attempts === 5, reported: counted ? 1 : 0 };
    });
  },
  driver: async ({ steps }, observe) => {
    try {
      observe('回ごとの状態', await play(steps));
    } catch (error) {
      observe('回ごとの状態', { error: String(error) });
    }
  },
  check: (_, trace, expected) =>
    differs('回ごとの状態', 'counted', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'プロセスごと止まった回を数えない',
      history: { enumerated: 0 },
      law: 'counted',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => {
          if (!Array.isArray(value)) throw new Error('状態が配列ではない');
          return {
            checkpoint,
            value: value.map(() => ({ tried: true, attempts: 0, quarantined: false, reported: 0 })),
          };
        }),
    },
  ],
});

/**
 * 1 回のジョブで、確かめる添付ファイルに起きること。switch は作っている途中の設定の変更（別の推論サーバーに替える）、
 * stop はプロセスをふつうに止める頼み
 */
const FILE_STEPS = ['crash', 'fail', 'outage', 'switch', 'stop'] as const;
type FileStep = (typeof FILE_STEPS)[number];
const FILE_LENGTH = 4;
const fileSequences = (length: number): FileStep[][] =>
  length === 0
    ? [[]]
    : fileSequences(length - 1).flatMap((rest) => FILE_STEPS.map((s) => [...rest, s]));

/** 添付ファイルの待ち時間（最長 1 日）が必ず過ぎる間隔 */
const FILE_RUN_INTERVAL_MS = 25 * 60 * 60_000;

async function playFile(steps: readonly FileStep[]) {
  let failure: { attempts: number; reason: string; nextAttemptAt: Date } | null = null;
  let inProgress = false;
  const semantic = {
    generationBuiltAt: async () => new Date(start),
    pendingAttachment: async (_, now) =>
      failure !== null && failure.nextAttemptAt > now
        ? null
        : {
            attachmentId: 'f-1',
            filename: '手順.txt',
            text: '# 手順\n本文\n# 戻し方\n本文',
            attempts: failure?.attempts ?? 0,
            interrupted: inProgress,
          },
    failAttachment: async (_id, _generation, next) => {
      failure = next;
      inProgress = false;
    },
    beginAttachment: async () => {
      inProgress = true;
    },
    postponeAttachment: async () => {
      inProgress = false;
    },
  } satisfies Partial<SemanticIndex>;
  const results: { tried: boolean; attempts: number; reported: number }[] = [];
  for (const [i, step] of steps.entries()) {
    const now = new Date(start + i * FILE_RUN_INTERVAL_MS);
    let tried = false;
    let reported = 0;
    const stopping = { aborted: false };
    await new Promise<void>((stop) => {
      const embed = async (texts: string[]): Promise<number[][]> => {
        if (!texts.some((text) => text.includes('本文'))) {
          if (step === 'outage') throw new Error('停止');
          return [[1]];
        }
        if (step === 'crash') {
          stop();
          return new Promise(() => {});
        }
        if (step === 'stop') {
          stopping.aborted = true;
          return [[1]];
        }
        throw new Error('失敗');
      };
      embedPendingAttachments({
        stopping,
        semantic: semantic as unknown as SemanticIndex,
        embedder: { model, embed },
        clock: { now: () => now },
        source: {
          checkModel: async () => {},
          isCurrent: async () => {
            tried = true;
            return step !== 'switch';
          },
        },
      }).then(
        ({ failed }) => {
          reported = failed.length;
          stop();
        },
        () => stop(),
      );
    });
    const after = await semantic.pendingAttachment(
      '',
      new Date(now.getTime() + FILE_RUN_INTERVAL_MS),
    );
    results.push({ tried, attempts: after?.attempts ?? -1, reported });
  }
  return results;
}

oracleProperty({
  id: 'attachment-embedding-attempts',
  owns: ['src/usecases/embeddings.ts#embedPendingAttachments'],
  law: {
    statement:
      '添付ファイルの失敗は、エラーが返っても、プロセスごと止まっても（次の回に）1 回と数えて返し、隔離はせずに試し続ける。推論サーバー全体の停止、途中の設定の変更、ふつうの終了は数えない。',
    authority: 'embedPendingAttachments のコメント、embeddings.test.ts の添付ファイルのテスト',
    limits: `${FILE_LENGTH} 回までのジョブの、${FILE_STEPS.length} 通りの起き方のすべての並び。待ち時間の長さと、ほかのファイルを先に作ることは embeddings.test.ts で確かめる。`,
  },
  histories: fileSequences(FILE_LENGTH).map((steps) => ({ steps })),
  label: ({ steps }) => steps.join(' → '),
  model: ({ steps }: { steps: FileStep[] }) => {
    let attempts = 0;
    let interrupted = false;
    return steps.map((step) => {
      const tried = !interrupted;
      const counted = interrupted || step === 'fail';
      if (counted) attempts++;
      interrupted = tried && step === 'crash';
      return { tried, attempts, reported: counted ? 1 : 0 };
    });
  },
  driver: async ({ steps }, observe) => {
    try {
      observe('回ごとの状態', await playFile(steps));
    } catch (error) {
      observe('回ごとの状態', { error: String(error) });
    }
  },
  check: (_, trace, expected) =>
    differs('回ごとの状態', 'counted', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'プロセスごと止まった回を数えない',
      history: { enumerated: 0 },
      law: 'counted',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => {
          if (!Array.isArray(value)) throw new Error('状態が配列ではない');
          return {
            checkpoint,
            value: value.map(() => ({ tried: true, attempts: 0, reported: 0 })),
          };
        }),
    },
  ],
});
