import { describe, expect, it } from 'vitest';
import { mcpSetup } from './mcp-setup';

describe('MCP と API のつなぎ方', () => {
  it('開いている画面のオリジンの /mcp と /api/v1、発行したトークンの入った設定とヘッダー、トークンの入っていないコマンドを出す', () => {
    expect(mcpSetup('https://knowledge.example.com', 'abc_-123', '<トークン>')).toEqual({
      url: 'https://knowledge.example.com/mcp',
      config: `{
  "mcpServers": {
    "knowledge": {
      "type": "http",
      "url": "https://knowledge.example.com/mcp",
      "headers": {
        "Authorization": "Bearer abc_-123"
      }
    }
  }
}`,
      header: 'Authorization: Bearer abc_-123',
      plugin:
        'claude plugin install knowledge --marketplace ylabo0717/knowledge --config url=https://knowledge.example.com/mcp',
      pluginConfigure: '/plugin configure knowledge@ylabo0717-knowledge',
      claudeCode:
        "claude mcp add --transport http --scope user knowledge https://knowledge.example.com/mcp --header 'Authorization: Bearer ${KNOWLEDGE_TOKEN}'",
      apiUrl: 'https://knowledge.example.com/api/v1',
    });
  });

  it('発行する前は、設定とヘッダーのトークンの場所に置き換える印を出す', () => {
    const { config, header } = mcpSetup('http://localhost:3000', null, '<トークン>');
    expect(JSON.parse(config).mcpServers.knowledge.headers).toEqual({
      Authorization: 'Bearer <トークン>',
    });
    expect(header).toBe('Authorization: Bearer <トークン>');
  });
});
