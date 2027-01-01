import { API_PREFIX } from './api';

/** AI エージェントを MCP（/mcp）に、スクリプトを API につなぐための値。画面に出し、利用者がコピーして使う先に貼る */
export interface McpSetup {
  /** MCP の接続先 */
  url: string;
  /** MCP クライアントの設定ファイルにそのまま貼る JSON */
  config: string;
  /** API（REST）の要求に付けるヘッダー（名前と値） */
  header: string;
  /** Claude Code に、接続の設定と Skill をまとめたプラグイン（plugins/knowledge）を入れるコマンド */
  plugin: string;
  /** プラグインにトークンを入れるため、Claude Code の中で実行するコマンド。値は画面の入力欄に入れる */
  pluginConfigure: string;
  /** Claude Code に接続だけを登録するコマンド。どのフォルダーで開いても使えるよう、--scope user で登録する */
  claudeCode: string;
  /** API（REST）の操作のパスの前に付く URL */
  apiUrl: string;
}

/** 接続だけを登録したときに、Claude Code がトークンを読む環境変数の名前 */
export const TOKEN_VARIABLE = 'KNOWLEDGE_TOKEN';

/**
 * origin はいま開いている画面のオリジン。/mcp と API は画面と同じオリジンで届く（本番は前段の Caddy、手元は proxy.ts が API へ渡す）。
 * ターミナルで実行するコマンドにはトークンの値を入れない。コマンドの履歴と、ほかのプロセスから見える引数に残るため。
 * secret は発行したばかりのトークンの値。発行する前は null で、置き換える場所を示す印 placeholder を入れる
 */
export function mcpSetup(origin: string, secret: string | null, placeholder: string): McpSetup {
  const url = `${origin}/mcp`;
  const authorization = `Bearer ${secret ?? placeholder}`;
  return {
    url,
    // type は、書かないと stdio のサーバーとして読むクライアントがあるので付ける
    config: JSON.stringify(
      {
        mcpServers: { knowledge: { type: 'http', url, headers: { Authorization: authorization } } },
      },
      null,
      2,
    ),
    header: `Authorization: ${authorization}`,
    plugin: `claude plugin install knowledge --marketplace ylabo0717/knowledge --config url=${url}`,
    pluginConfigure: '/plugin configure knowledge@ylabo0717-knowledge',
    // シェルに展開させず、Claude Code に、つなぐたびに環境変数を読ませる
    claudeCode: `claude mcp add --transport http --scope user knowledge ${url} --header 'Authorization: Bearer \${${TOKEN_VARIABLE}}'`,
    apiUrl: `${origin}${API_PREFIX}`,
  };
}
