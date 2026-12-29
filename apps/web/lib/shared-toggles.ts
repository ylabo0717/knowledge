/** ノートごとの、する・していないの状態。同じノートを出すすべての部品が共有する */
export interface SharedToggle {
  /** この画面（タブ）で API が返した状態。まだ送っていなければ undefined で、部品は描いたときの値を出す */
  readonly on: boolean | undefined;
  /** 送っている途中か */
  readonly sending: boolean;
}

/**
 * 同じノートのボタンが共有する、する・していないの状態。この画面で API が返した状態をノートごとに覚え、同じノートを出す部品をすべてそれにそろえる。
 * Next.js は戻る・進むのために前の画面を描いたまま残すので、描いたときの値だけでは、別の入口で変えてから戻ると古い状態が残る。
 * 送っている間は、同じノートのどのボタンからも送らない（二重送信しない）。ログインとログアウトはページごと読み込み直すので、
 * 覚えた状態がほかの人に引き継がれることはない
 */
export function createSharedToggles() {
  const states = new Map<string, SharedToggle>();
  const listeners = new Set<() => void>();
  const set = (id: string, state: SharedToggle) => {
    states.set(id, state);
    for (const listener of listeners) listener();
  };
  return {
    /** 状態が変わったら listener を呼ぶ。返す関数で外す（useSyncExternalStore の subscribe） */
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** id の状態。変わるまで同じオブジェクトを返す（useSyncExternalStore の getSnapshot） */
    get(id: string): SharedToggle | undefined {
      return states.get(id);
    },
    /** 一覧の再取得中に押したボタンや、押して応答を待っているボタンを古い値に戻さない。 */
    reconcile(ids: string[]) {
      const before = new Map(ids.map((id) => [id, states.get(id)]));
      return (enabled: string[]) => {
        const on = new Set(enabled);
        let removed = false;
        for (const [id, previous] of before) {
          if (previous?.sending || states.get(id) !== previous) continue;
          const enabledNow = on.has(id);
          if (!enabledNow && previous?.on !== false) removed = true;
          set(id, { on: enabledNow, sending: false });
        }
        return removed;
      };
    },
    /** この画面（タブ）で「する」にしたノートの ID */
    turnedOn(): string[] {
      return [...states].filter(([, { on }]) => on === true).map(([id]) => id);
    },
    /**
     * want（する・やめる）を request で送り、API が返した状態を覚えて返す。
     * 同じノートを送っている途中なら送らずに null。送れなければ覚えた状態を変えずに誤りを投げる（押し直せば送り直す）
     */
    async send(
      id: string,
      want: boolean,
      request: (want: boolean) => Promise<boolean>,
    ): Promise<boolean | null> {
      const before = states.get(id);
      if (before?.sending) return null;
      set(id, { on: before?.on, sending: true });
      try {
        const on = await request(want);
        set(id, { on, sending: false });
        return on;
      } catch (error) {
        set(id, { on: before?.on, sending: false });
        throw error;
      }
    },
  };
}

export type SharedToggles = ReturnType<typeof createSharedToggles>;
