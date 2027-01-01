// E2E で動かす API・ジョブ処理・画面のサーバーに NODE_OPTIONS の --require で読み込ませ、この機械の外への接続を止めて、つなごうとした相手を書き残す。
// 書き残した相手は outbound.ts が確かめる。止めるのは、テストの結果を外のサイトの状態で変えないため。
// fetch も SMTP も DB の接続も net.Socket の connect を通るので、送り方によらず見つかる。見つけられないのは UDP と、Node.js でないプロセスの通信
const { appendFileSync } = require('node:fs');
const { Socket } = require('node:net');

const log = process.env.E2E_OUTBOUND_LOG;
// 読み込まれたことの印。なければ、外へつながなかったのではなく、見張れていない
appendFileSync(log, '');

const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  // net.connect と tls.connect は、そろえた引数を 1 つの配列にして渡す
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  const { host, path } =
    typeof first === 'object' ? first : { host: typeof second === 'string' ? second : undefined };
  const local =
    path || !host || host === 'localhost' || host === '::1' || /^127(\.\d+){3}$/.test(host);
  if (local) return connect.apply(this, args);
  appendFileSync(log, `${host}\n`);
  process.nextTick(() => this.destroy(new Error(`E2E では外へつながない: ${host}`)));
  return this;
};
