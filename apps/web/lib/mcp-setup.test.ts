import { describe, expect, it } from 'vitest';
import { mcpSetup } from './mcp-setup';

describe('MCP と API のつなぎ方', () => {
  it('開いている画面のオリジンの /mcp と /api/v1、発行したトークンの入ったヘッダーとコマンドを出す', () => {
    expect(mcpSetup('https://knowledge.example.com', 'abc_-123', '<トークン>')).toEqual({
      url: 'https://knowledge.example.com/mcp',
      header: 'Authorization: Bearer abc_-123',
      plugin:
        'claude plugin install knowledge --marketplace ylabo0717/knowledge --config url=https://knowledge.example.com/mcp --config "token=abc_-123"',
      claudeCode:
        'claude mcp add --transport http --scope user knowledge https://knowledge.example.com/mcp --header "Authorization: Bearer abc_-123"',
      apiUrl: 'https://knowledge.example.com/api/v1',
    });
  });

  it('発行する前は、トークンの場所に置き換える印を出す', () => {
    const { header, plugin, claudeCode } = mcpSetup('http://localhost:3000', null, '<トークン>');
    expect(header).toBe('Authorization: Bearer <トークン>');
    // < と > はシェルの記号なので、引用符の中に入れる
    expect(plugin).toContain('--config "token=<トークン>"');
    expect(claudeCode).toContain('--header "Authorization: Bearer <トークン>"');
  });
});
