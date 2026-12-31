import { AsyncLocalStorage } from 'node:async_hooks';
import { getLogger } from '@knowledge/logger';
import { getMeter } from '@knowledge/metrics';

const logger = getLogger(['api', 'mcp']);

/** ツールを 1 回呼ぶ要求の、結果の記録。ツールの側が、わかったことを書き込む */
export interface ToolCall {
  /** 要求に書かれた名前。ない名前や秘密の値も入りうるので、記録には使わない */
  readonly requested: unknown;
  /** ツールの名前。登録したツールと同じ名前だったときだけ入る */
  tool?: string;
  /** 手続きを終えたときの結果。成功なら OK、失敗ならエラーの code */
  outcome?: string;
}

/**
 * ツールを呼ぶ要求の応答を流し終えたら、1 行の記録と計測を残す関数を作る。
 * ツールの失敗は HTTP では 200 で返るので、要求の記録（requestLog）だけでは失敗が数えられない。
 * 引数・本文・エラーの文は残さない。要求の ID はログの文脈から付くので、同じ要求の requestLog の行と合わせて読める
 */
export function toolCallLog() {
  // 名前・属性・区切りは OpenTelemetry の MCP の決まり
  const duration = getMeter().createHistogram('mcp.server.operation.duration', {
    description: 'MCP のツールを 1 回呼ぶ時間',
    unit: 's',
    advice: {
      explicitBucketBoundaries: [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 30, 60, 120, 300],
    },
  });
  return async (call: ToolCall, respond: () => Promise<Response>): Promise<Response> => {
    const start = performance.now();
    let bytes = 0;
    // 本文は要求の処理を離れてから流れるので、ログの文脈（要求の ID）をここで持たせておく
    const record = AsyncLocalStorage.bind((unfinished: string) => {
      const { tool = 'unknown', outcome = unfinished } = call;
      const ms = performance.now() - start;
      duration.record(ms / 1000, {
        'mcp.method.name': 'tools/call',
        'gen_ai.tool.name': tool,
        ...(outcome !== 'OK' && { 'error.type': outcome }),
      });
      logger.info('{tool} {outcome}', { tool, outcome, ms: Math.round(ms * 10) / 10, bytes });
    });
    const response = await respond();
    if (response.body === null) {
      record('INVALID_REQUEST');
      return response;
    }
    const counted = response.body.pipeThrough(
      new TransformStream({
        transform: (chunk: Uint8Array, controller) => {
          bytes += chunk.byteLength;
          controller.enqueue(chunk);
        },
        // 手続きまで届かずに終わったのは、ツールがないか、引数の形が違う要求
        flush: () => record('INVALID_REQUEST'),
        // cancel は Node.js にはあるが、TypeScript のブラウザーと共通の型にはまだない
        cancel: () => record('CANCELLED'),
      } as Transformer<Uint8Array, Uint8Array>),
    );
    return new Response(counted, response);
  };
}
