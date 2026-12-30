/**
 * 数に限りのあるもの（worker スレッドなど）を、頼んだ人の間で公平に使う順番待ち。同時に使えるのは slots 個まで、1 人では perPerson 個まで。
 * 空いたら、待っている人を 1 人ずつ順に回す。1 人が重い処理をいくつも頼んでも、ほかの人はそのすべてを待たずに済む。
 * API は 1 つのプロセスで動かすので、メモリーで数える
 */
export class FairTurns<Person> {
  private running = 0;
  /** 1 人ずつの、いま使っている数。使っていない人は入れない */
  private readonly using = new Map<Person, number>();
  /** 1 人ずつの、待っているもの（頼んだ順）。人は順番の来る順に並べ、待つものがない人は入れない */
  private readonly waiting = new Map<Person, (() => void)[]>();

  constructor(
    private readonly slots: number,
    private readonly perPerson: number,
  ) {}

  /** 順番が来るまで待って work を動かす。成功しても失敗しても、終わったら次に譲る */
  async run<T>(person: Person, work: () => Promise<T>): Promise<T> {
    if (this.canStart(person)) this.start(person);
    else {
      await new Promise<void>((resolve) => {
        const mine = this.waiting.get(person);
        if (mine === undefined) this.waiting.set(person, [resolve]);
        else mine.push(resolve);
      });
    }
    try {
      return await work();
    } finally {
      this.leave(person);
    }
  }

  private canStart(person: Person): boolean {
    return this.running < this.slots && (this.using.get(person) ?? 0) < this.perPerson;
  }

  private start(person: Person): void {
    this.running++;
    this.using.set(person, (this.using.get(person) ?? 0) + 1);
  }

  private leave(person: Person): void {
    this.running--;
    const left = (this.using.get(person) ?? 0) - 1;
    if (left > 0) this.using.set(person, left);
    else this.using.delete(person);
    for (const [next, queue] of this.waiting) {
      if (!this.canStart(next)) continue;
      const resolve = queue.shift();
      // まだ待つものがあれば、列の最後に並び直す
      this.waiting.delete(next);
      if (queue.length > 0) this.waiting.set(next, queue);
      // 待っていた側が動き出す前に数えておき、その間に来た人に取られないようにする
      this.start(next);
      resolve?.();
      return;
    }
  }
}
