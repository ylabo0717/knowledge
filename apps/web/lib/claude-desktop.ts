import { downloadZip } from 'client-zip';

/** 拡張ファイルの版。public/claude-desktop/server.mjs か下の manifest を変えたら上げる（claude-desktop.test.ts が確かめる）。Claude Desktop は、入れてある版と比べて見せる */
const VERSION = '1.0.0';

/** 入れるときに Claude Desktop が出す文字 */
export interface ExtensionText {
  description: string;
  urlTitle: string;
  urlDescription: string;
  tokenTitle: string;
  tokenDescription: string;
}

/**
 * Claude Desktop の拡張ファイル（.mcpb）を、ブラウザーの中で作る。中身は、knowledge の /mcp へ中継する 1 つのスクリプトと、その説明（manifest.json）。
 * 起動する Node.js は Claude Desktop に入っているので、利用者は何も入れなくてよい。
 * 接続先（url）は、いま開いている画面から埋める。トークンは sensitive にして、Claude Desktop が OS の資格情報の保管場所に入れる（設定ファイルに書くと、平文で残る）
 */
export async function claudeDesktopExtension(
  url: string,
  locale: string,
  server: string,
  text: ExtensionText,
): Promise<Blob> {
  const manifest = {
    manifest_version: '0.3',
    name: 'knowledge',
    version: VERSION,
    description: text.description,
    author: { name: 'knowledge' },
    server: {
      type: 'node',
      entry_point: 'server.mjs',
      mcp_config: {
        command: 'node',
        // biome-ignore-start lint/suspicious/noTemplateCurlyInString: Claude Desktop が起動するときに置き換える
        args: ['${__dirname}/server.mjs'],
        env: {
          KNOWLEDGE_MCP_URL: '${user_config.url}',
          KNOWLEDGE_TOKEN: '${user_config.token}',
          KNOWLEDGE_LOCALE: locale,
        },
        // biome-ignore-end lint/suspicious/noTemplateCurlyInString: ここまで
      },
    },
    // ツールはトークンの権限で変わるので、つないだあとに knowledge が答える
    tools_generated: true,
    user_config: {
      url: {
        type: 'string',
        title: text.urlTitle,
        description: text.urlDescription,
        default: url,
        required: true,
      },
      token: {
        type: 'string',
        title: text.tokenTitle,
        description: text.tokenDescription,
        sensitive: true,
        required: true,
      },
    },
  };
  return downloadZip([
    { name: 'manifest.json', input: JSON.stringify(manifest, null, 2) },
    { name: 'server.mjs', input: server },
  ]).blob();
}
