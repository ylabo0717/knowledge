/** ブラウザーの document の代わり。show と hide で見えるかを変え、visibilitychange を送る */
export class FakeDocument extends EventTarget {
  visibilityState: DocumentVisibilityState;

  constructor(state: DocumentVisibilityState = 'visible') {
    super();
    this.visibilityState = state;
  }

  show() {
    this.visibilityState = 'visible';
    this.dispatchEvent(new Event('visibilitychange'));
  }

  hide() {
    this.visibilityState = 'hidden';
    this.dispatchEvent(new Event('visibilitychange'));
  }
}
