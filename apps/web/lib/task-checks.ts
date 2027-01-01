/** 未完了タスクの一覧で読み書きする、ノートの下書き */
export interface TaskDraft {
  version: number;
  markdown: string;
}

export interface TaskStore {
  /** いまの下書き */
  read(): Promise<TaskDraft>;
  /** version の下書きの本文を markdown に替え、保存した下書きを返す。ほかで変わっていたら TaskChanged、ほかのわけで断られたら TaskRefused を投げる */
  write(draft: TaskDraft): Promise<TaskDraft>;
}

/** 一覧を開いたあとに本文が変わっていて、行番号がどのタスクのものか分からなくなった */
export class TaskChanged extends Error {}

/** サーバーが断り、何も保存していない。わけは cause */
export class TaskRefused extends Error {}

/** 送ったが、保存できたかを確かめられなかった */
export class TaskUnsure extends Error {
  /** rewritten は、確かめる前にほかで本文が変わっていて、行番号も分からなくなったか */
  constructor(readonly rewritten: boolean) {
    super();
  }
}

/** 画面に出す状態 */
export interface TaskChecksState {
  /** チェックを付けて見せる行。送っている間は、押したとおりに見せる */
  done: ReadonlySet<number>;
  /** 保存した下書きのバージョン番号 */
  version: number;
  sending: boolean;
  /** 送れなかったわけ。次に押すと消える */
  failure: unknown;
}

/** 行の先頭の、引用とリストの記号に続くチェックボックス。ほかの所の [ ] は替えない */
const TASK_BOX = /^((?:[ \t>*+-]|\d+[.)])*)\[([ xX])\](?=\s)/;

const NEWLINE = /\r\n?|\n/;

/** 本文の line 行目（1 から）のタスクのチェックを done にした本文。その行がタスクでなければ null */
function withTask(markdown: string, line: number, done: boolean): string | null {
  // 区切りも残すので、行は 1 つおきに並ぶ
  const parts = markdown.split(/(\r\n?|\n)/);
  const at = (line - 1) * 2;
  const text = parts[at];
  if (text === undefined || !TASK_BOX.test(text)) return null;
  parts[at] = text.replace(TASK_BOX, `$1[${done ? 'x' : ' '}]`);
  return parts.join('');
}

/**
 * 1 つのノートの未完了タスクを、一覧で完了にするか、取り消す。version は一覧を読んだときの下書きのバージョン番号、lines はタスクの行番号。
 * 押したものは 1 つずつ順に送る（続けて押しても、前の保存と食い違わない）。一覧を読んだあとに本文が変わっていたら、何も書かずに TaskChanged にする。
 * ただし、前に送ったものが保存できたか分からないうちに変わっていたら、TaskUnsure（rewritten が true）にする。
 * 保存できなければ、まだ送っていないものも含めて、保存してある状態に戻す
 */
export function createTaskChecks({
  version,
  lines,
  store,
  onChange,
}: {
  version: number;
  lines: readonly number[];
  store: TaskStore;
  onChange: (state: TaskChecksState) => void;
}) {
  let saved: ReadonlySet<number> = new Set();
  let wanted = new Set<number>();
  /** 最後に保存したか読んだ下書き。保存できたか分からなくなったら読み直す */
  let draft: TaskDraft | null = null;
  /** 送ったが、保存できたか分からない本文 */
  let unsure: string | null = null;
  /** unsure で変えた行。確かめられたら、もう一度押していないかぎり、画面を保存してある状態に合わせる */
  let unsureLine: number | null = null;
  let sending = false;

  const notify = (failure: unknown = null) =>
    onChange({ done: new Set(wanted), version, sending, failure });

  function accept(next: TaskDraft) {
    draft = next;
    version = next.version;
    unsure = null;
    const texts = next.markdown.split(NEWLINE);
    saved = new Set(
      lines.filter((line) => (TASK_BOX.exec(texts[line - 1] ?? '')?.[2] ?? ' ') !== ' '),
    );
  }

  async function reread(): Promise<TaskDraft> {
    const read = await store.read();
    // 応答だけが届かなかった前の保存なら、本文は送ったものと同じ
    if (read.version !== version && read.markdown !== unsure) {
      throw unsure === null ? new TaskChanged() : new TaskUnsure(true);
    }
    accept(read);
    if (unsureLine !== null) {
      if (saved.has(unsureLine)) wanted.add(unsureLine);
      else wanted.delete(unsureLine);
      unsureLine = null;
    }
    return read;
  }

  async function save(from: TaskDraft, line: number, done: boolean) {
    const markdown = withTask(from.markdown, line, done);
    if (markdown === null) throw new TaskChanged();
    unsure = markdown;
    try {
      const written = await store.write({ version: from.version, markdown });
      if (written.markdown !== markdown) throw new TaskChanged();
      accept(written);
    } catch (error) {
      if (error instanceof TaskChanged || error instanceof TaskRefused) {
        unsure = null;
        throw error;
      }
      // 応答だけが届かなかったのかもしれない。保存したのに「変更できませんでした」と言わないよう、読んで確かめる
      unsureLine = line;
      const read = await store.read().catch(() => {
        throw new TaskUnsure(false);
      });
      unsureLine = null;
      // 保存してから、ほかで変わったのかもしれない
      if (read.markdown !== markdown && read.version !== from.version) throw new TaskUnsure(true);
      accept(read);
      if (read.markdown !== markdown) throw error;
    }
  }

  /** 押したとおりに保存できていない、最初の行 */
  const unsaved = () => lines.find((line) => wanted.has(line) !== saved.has(line));

  async function run() {
    sending = true;
    notify();
    let failure: unknown = null;
    while (unsaved() !== undefined) {
      try {
        const from = draft ?? (await reread());
        // 1 度送ったら、応答を受け取るまで使わない
        draft = null;
        // 読み直すと、保存してある状態も押したものも変わることがあるので、送るものはそのあとで選ぶ
        const line = unsaved();
        if (line !== undefined) await save(from, line, wanted.has(line));
      } catch (error) {
        failure = error;
        wanted = new Set(saved);
        break;
      }
    }
    sending = false;
    notify(failure);
  }

  return {
    set(line: number, done: boolean) {
      if (line === unsureLine) unsureLine = null;
      if (done) wanted.add(line);
      else wanted.delete(line);
      if (sending) notify();
      else void run();
    },
  };
}
