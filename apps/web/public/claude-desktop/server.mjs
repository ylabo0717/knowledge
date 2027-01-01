// Claude Desktop が起動する、標準入出力と knowledge の /mcp（Streamable HTTP）の中継。
// Claude Desktop のリモートの接続先には Anthropic のクラウドからつなぐので、LAN や VPN の中だけで動く knowledge には届かない。
// 利用者の PC で動くこれを挟むと、knowledge を外に公開せずに使える。
// ツールも権限の判定も knowledge に任せ、ここでは中身を見ない。利用者の PC に入れたものを直すのは難しいので、できるだけ何も足さない。
//
// トークンは環境変数だけで受け取る。起動の引数は、ほかのプログラムからも見える。標準エラーは Claude Desktop がログに残すので、トークンを書かない
import { createInterface } from 'node:readline';
import * as tls from 'node:tls';

const { KNOWLEDGE_MCP_URL = '', KNOWLEDGE_TOKEN = '', KNOWLEDGE_LOCALE } = process.env;
/** 利用者に出す文。言語は、拡張ファイルを作った画面と同じにする */
const say = (ja, en) => (KNOWLEDGE_LOCALE === 'ja' ? ja : en);
const url = URL.canParse(KNOWLEDGE_MCP_URL) ? new URL(KNOWLEDGE_MCP_URL) : null;
// 暗号化しない HTTP では、トークンと非公開ノートの本文が途中で読める。手元で動かす knowledge だけは通す
const safe =
  url?.protocol === 'https:' ||
  (url?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
const quit = (text) => {
  console.error(text);
  process.exit(1);
};
if (!safe) {
  quit(
    say(
      '接続先の URL は https:// で始めてください。拡張機能の設定で直せます。',
      "The server URL must start with https://. You can change it in the extension's settings.",
    ),
  );
}
// 途中の改行や全角の文字が混じると、fetch がトークンの値を入れた例外を投げる
if (!/^[\x21-\x7e]+$/.test(KNOWLEDGE_TOKEN)) {
  quit(
    say(
      '拡張機能の設定で、knowledge で発行したトークンを入力してください。',
      "Enter a token you created in knowledge in the extension's settings.",
    ),
  );
}

// 組織の認証局で出した証明書は、OS には入っていても、Node.js は既定では信用しない。古い Node.js にはこの口がない
if (url.protocol === 'https:' && tls.setDefaultCACertificates) {
  tls.setDefaultCACertificates([
    ...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')]),
  ]);
}

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
// 読む側がいなくなったら、続ける意味がない
process.stdout.on('error', () => process.exit(0));

/** 返事を待っている要求。キーは要求の ID */
const waiting = new Map();
/** initialize で決まった仕様の版。2025 年版の仕様は、そのあとの要求のヘッダーに求める */
let negotiated;

function headers({ method, params }) {
  const version = params?._meta?.['io.modelcontextprotocol/protocolVersion'] ?? negotiated;
  return {
    authorization: `Bearer ${KNOWLEDGE_TOKEN}`,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...(version && { 'mcp-protocol-version': version }),
    // 2026 年版の仕様は、中身と同じ操作の名前をヘッダーにも求める
    ...(method && { 'mcp-method': method }),
    ...(method === 'tools/call' && params?.name && { 'mcp-name': params.name }),
  };
}

/** 応答の中の JSON-RPC のメッセージ */
async function* messages(response) {
  const type = response.headers.get('content-type') ?? '';
  if (type.startsWith('application/json')) {
    yield await response.json();
  } else if (type.startsWith('text/event-stream')) {
    let rest = '';
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      const events = (rest + chunk).split(/\r?\n\r?\n/);
      rest = events.pop();
      for (const event of events) {
        const data = event
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice('data:'.length))
          .join('\n');
        if (data.trim() !== '') yield JSON.parse(data);
      }
    }
  }
}

/** 中継できなかった理由。Claude がそのまま利用者に伝えるので、次にすることまで書く */
function refused({ ok, status }) {
  if (ok) {
    return say(
      'knowledge から返事がありませんでした。拡張機能の設定で、接続先の URL を確かめてください。',
      "knowledge didn't reply. Check the server URL in the extension settings.",
    );
  }
  if (status === 401) {
    return say(
      'knowledge のトークンが無効か、期限が切れています。knowledge の「AI とつなぐ（MCP）」で新しいトークンを発行し、Claude Desktop の拡張機能の設定で入れ替えてください。',
      'The knowledge token is invalid or expired. Create a new token under “Connect AI (MCP)” in knowledge, and replace it in the extension settings in Claude Desktop.',
    );
  }
  if (status === 429) {
    return say(
      'knowledge への要求が多すぎます。少し待ってからやり直してください。',
      'Too many requests to knowledge. Wait a moment and try again.',
    );
  }
  return say(
    `knowledge が要求を受け付けませんでした（HTTP ${status}）。拡張機能の設定で、接続先の URL を確かめてください。`,
    `knowledge didn't accept the request (HTTP ${status}). Check the server URL in the extension settings.`,
  );
}

/** 要求を送る前に分かる失敗（名前・接続・証明書）。ほかの失敗では、knowledge がもう処理したかもしれない */
const NOT_SENT =
  /^(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT)$|CERT|^ERR_(TLS|SSL)|^UNABLE_TO/;

async function relay(message) {
  const expectsReply = message.id !== undefined && message.method !== undefined;
  const fail = (text) =>
    expectsReply
      ? send({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: text } })
      : console.error(text);
  const abort = new AbortController();
  if (expectsReply) waiting.set(message.id, abort);
  let replied = false;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: headers(message),
      body: JSON.stringify(message),
      // ほかの所へ送り直すと、トークンを知らない相手に見せることになる
      redirect: 'manual',
      signal: abort.signal,
    });
    for await (const reply of messages(response)) {
      // エラーの本文（application/problem+json ではない、JSON-RPC のもの）は、HTTP の状態によらずそのまま渡す
      if (reply?.jsonrpc !== '2.0') continue;
      if (reply.id === message.id && !reply.method) {
        replied = true;
        if (message.method === 'initialize') negotiated = reply.result?.protocolVersion;
      }
      send(reply);
    }
    if (replied || (response.ok && !expectsReply)) return;
    fail(refused(response));
  } catch (error) {
    // 取り消した要求には返事をしない（MCP の仕様）。返事を渡したあとに切れたなら、伝えることはない
    if (abort.signal.aborted || replied) return;
    const reason = error.cause?.code ?? error.name;
    fail(
      NOT_SENT.test(reason)
        ? say(
            `knowledge（${url.host}）につながりませんでした（${reason}）。トークンではなく、ネットワークの問題です。いつも knowledge を開くネットワークか VPN につながっているかを確かめてください。`,
            `Couldn't reach knowledge (${url.host}): ${reason}. This is a network problem, not a token problem. Check that you're on the network or VPN you normally use to open knowledge.`,
          )
        : say(
            `knowledge からの返事を受け取れませんでした（${reason}）。変更は済んでいるかもしれません。やり直す前に、knowledge で確かめてください。`,
            `Couldn't get a reply from knowledge (${reason}). The change may already be made. Check in knowledge before trying again.`,
          ),
    );
  } finally {
    waiting.delete(message.id);
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  if (line.trim() === '') continue;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    continue;
  }
  if (message === null || typeof message !== 'object') {
    send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
    continue;
  }
  if (message.method === 'notifications/cancelled') waiting.get(message.params?.requestId)?.abort();
  relay(message);
}
