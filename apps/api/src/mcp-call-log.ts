import { AsyncLocalStorage } from 'node:async_hooks';
import { getLogger } from '@knowledge/logger';
import { getMeter } from '@knowledge/metrics';
import type { CallToolResult } from '@modelcontextprotocol/server';

const logger = getLogger(['api', 'mcp']);

interface ToolCall {
  /** 登録したツールの名前。要求に書かれた名前がどれでもなければ undefined（何が書かれているか分からないので、名前は残さない） */
  tool: string | undefined;
  /** 呼んだ側が待つのをやめると止まる */
  signal: AbortSignal;
  /** 失敗したときの code */
  failure: () => string;
}

/**
 * ツールを 1 回呼ぶたびに、1 行の記録と計測を残す関数を作る。
 * ツールの失敗は HTTP では 200 で返るので、要求の記録（requestLog）だけでは失敗が数えられない。
 * 引数・本文・エラーの文は残さない。要求の ID はログの文脈から付くので、同じ要求の requestLog の行と合わせて読める。
 * 計測の名前・属性・区切りは OpenTelemetry の MCP の決まり。SDK の openTelemetry の設定でも同じ計測が出るが、
 * 失敗がどれも tool_error になり、想定外の失敗だけを監視で知らせられないので使わない
 */
export function toolCallLog() {
  const duration = getMeter().createHistogram('mcp.server.operation.duration', {
    description: 'MCP のツールを 1 回呼ぶ時間',
    unit: 's',
    advice: {
      explicitBucketBoundaries: [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 30, 60, 120, 300],
    },
  });
  return async <R>({ tool = 'unknown', signal, failure }: ToolCall, run: () => Promise<R>) => {
    const start = performance.now();
    /** bytes は、AI が読む文の大きさ */
    const record = (outcome: string, bytes: number) => {
      signal.removeEventListener('abort', cancelled);
      const ms = performance.now() - start;
      duration.record(ms / 1000, {
        'mcp.method.name': 'tools/call',
        'gen_ai.tool.name': tool,
        ...(outcome !== 'OK' && { 'error.type': outcome }),
      });
      logger.info('{tool} {outcome}', { tool, outcome, ms: Math.round(ms * 10) / 10, bytes });
    };
    // 止めるのは要求の処理の外なので、ログの文脈（要求の ID）をここで持たせておく
    const cancelled = AsyncLocalStorage.bind(() => record('CANCELLED', 0));
    signal.addEventListener('abort', cancelled);
    try {
      const result = await run();
      const { isError = false, content } = result as CallToolResult;
      if (!signal.aborted) {
        const bytes = content.reduce(
          (sum, each) => sum + (each.type === 'text' ? Buffer.byteLength(each.text) : 0),
          0,
        );
        record(isError ? failure() : 'OK', bytes);
      }
      return result;
    } catch (error) {
      if (!signal.aborted) record(failure(), 0);
      throw error;
    }
  };
}
