import type { TaskMarks } from './api';
import { fingerprintOf } from './fingerprint';

/** チェックリストの項目の文と、それがある所（節の見出しと、上の項目の文） */
export interface TaskItem {
  text: string;
  under: string;
}

/**
 * チェックリストの項目を見分ける印。文がノートに 1 つだけなら文の指紋で決め、節や順番を変えてもチェックを残す。
 * 同じ文がほかにもあれば、ある所も合わせた指紋にし、それでも同じなら何番目かといくつあるかを添える。
 * 同じ文の項目が増減したときは印が当たらなくなるので、済ませていない項目にチェックが移らない。
 * 文そのものは、読んだ人の記録としてサーバーに残さない
 */
export function taskKeys(items: readonly TaskItem[]): string[] {
  const texts = countOf(items.map(({ text }) => text));
  const names = items.map(({ text, under }) =>
    (texts.get(text) ?? 0) > 1 ? `${under}\n${text}` : text,
  );
  const totals = countOf(names);
  const seen = new Map<string, number>();
  return names.map((name) => {
    const nth = (seen.get(name) ?? 0) + 1;
    seen.set(name, nth);
    return `${fingerprintOf(name)}#${nth}:${totals.get(name)}`;
  });
}

const countOf = (names: readonly string[]) => {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
};

/** 変換した本文の、まだ済んでいない項目のチェックボックス（packages/markdown） */
const OPEN_BOX = '<input type="checkbox" disabled';

/** 本文の、まだ済んでいないチェックリストの項目の数 */
export const openTaskCount = (html: string) => html.split(OPEN_BOX).length - 1;

export interface TaskMarkStore {
  read(): Promise<TaskMarks>;
  /** add を付け、remove を外して、確定した印を返す */
  change(change: { add: string[]; remove: string[] }): Promise<TaskMarks>;
}

export interface TaskMarksState {
  /** 付いている印。送っている間は、押したとおりに見せる。まだ読めていなければ null */
  keys: ReadonlySet<string> | null;
  /** 最後に読んだときに公開中だった版の番号 */
  revision: number | null;
  /** できなかったこと。送り終えるまでは、あとの変更が保存できても残し、次に押すか読めたら消える */
  failed: { at: 'load' | 'save'; error: unknown } | null;
}

/**
 * 1 つのノートの自分用のチェック。押したとおりにすぐ見せ、変えた印だけを 1 つずつ順に送る（送っている間に押したものは、まとめて次に送る）。
 * 保存できたか分からなければ読み直し、実際に残っている状態を見せる。同じ変更は何度送っても同じ結果なので、応答だけが届かなくても食い違わない
 */
export function createTaskMarks(store: TaskMarkStore, onChange: (state: TaskMarksState) => void) {
  let saved: ReadonlySet<string> | null = null;
  let revision: number | null = null;
  let failed: TaskMarksState['failed'] = null;
  /** 送っている変更と、まだ送っていない変更 */
  let sending = new Map<string, boolean>();
  let waiting = new Map<string, boolean>();
  let busy = false;

  const accept = (marks: TaskMarks) => {
    saved = new Set(marks.keys);
    revision = marks.revision;
  };

  const notify = () => {
    const keys = saved && new Set(saved);
    for (const [key, on] of [...sending, ...waiting]) {
      if (on) keys?.add(key);
      else keys?.delete(key);
    }
    onChange({ keys, revision, failed });
  };

  async function run() {
    if (busy) return;
    busy = true;
    while (waiting.size > 0) {
      sending = waiting;
      waiting = new Map();
      const wanted = (on: boolean) =>
        [...sending].filter(([, value]) => value === on).map(([key]) => key);
      let error: unknown;
      try {
        accept(await store.change({ add: wanted(true), remove: wanted(false) }));
      } catch (caught) {
        error = caught;
        const read = await store.read().catch(() => null);
        if (read !== null) accept(read);
      }
      // 応答だけが届かず、変更は残っていたのなら、できなかったとは言わない
      if ([...sending].some(([key, on]) => saved?.has(key) !== on)) failed = { at: 'save', error };
      sending = new Map();
      notify();
    }
    busy = false;
  }

  return {
    /** 保存してある印を読む。送っている間は、その応答のほうが新しいので読まない */
    async load() {
      if (busy) return;
      busy = true;
      try {
        accept(await store.read());
        failed = null;
      } catch (error) {
        failed = { at: 'load', error };
      }
      busy = false;
      notify();
      void run();
    },
    /** keys の印を付けるか外す */
    set(keys: readonly string[], on: boolean) {
      if (!busy) failed = null;
      for (const key of keys) waiting.set(key, on);
      notify();
      void run();
    },
  };
}
