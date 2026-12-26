import { API_PREFIX } from './api';

/** AI エージェントを MCP（/mcp）に、スクリプトを API につなぐための値。画面に出し、利用者がコピーして使う先に貼る */
export interface McpSetup {
  /** MCP のサーバーの URL */
  url: string;
  /** 要求に付けるヘッダー（名前と値）。MCP と API で同じ */
  header: string;
  /** Claude Code に、接続の設定と Skill をまとめたプラグイン（plugins/knowledge）を入れるコマンド */
  plugin: string;
  /** Claude Code に接続だけを登録するコマンド。どのフォルダーで開いても使えるよう、--scope user で登録する */
  claudeCode: string;
  /** API（REST）の操作のパスの前に付く URL */
  apiUrl: string;
}

/**
 * origin はいま開いている画面のオリジン。/mcp と API は画面と同じオリジンで届く（本番は前段の Caddy、手元は proxy.ts が API へ渡す）。
 * secret は発行したばかりのトークンの値。発行する前は null で、置き換える場所を示す印 placeholder を入れる
 */
export function mcpSetup(origin: string, secret: string | null, placeholder: string): McpSetup {
  const url = `${origin}/mcp`;
  const token = secret ?? placeholder;
  const header = `Authorization: Bearer ${token}`;
  return {
    url,
    header,
    plugin: `claude plugin install knowledge --marketplace ylabo0717/knowledge --config url=${url} --config "token=${token}"`,
    claudeCode: `claude mcp add --transport http --scope user knowledge ${url} --header "${header}"`,
    apiUrl: `${origin}${API_PREFIX}`,
  };
}
