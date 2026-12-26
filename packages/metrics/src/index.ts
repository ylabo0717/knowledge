import { hostname } from 'node:os';
import { getLogger } from '@knowledge/logger';
import { DiagLogLevel, diag, metrics } from '@opentelemetry/api';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';

/**
 * API とジョブ処理で共通の、OpenTelemetry の計測。
 * 自動計装は使わない（理由は、使うと落とす .dependency-cruiser.cjs の no-auto-instrumentation）。
 * 送り先（OTEL_EXPORTER_OTLP_ENDPOINT）があるときだけ、30 秒おきにまとめて送る。なければ記録は何もしない。
 *
 * getMeter は setupMetrics() のあとに呼ぶ。先に呼ぶと、送らない計測器が返る（OpenTelemetry の決まり）
 */

export type { Meter } from '@opentelemetry/api';

const EXPORT_INTERVAL_MS = 30_000;

/** プロセスの入口で一度だけ呼ぶ。service は計測を出したプロセスの名前 */
export function setupMetrics(service: 'knowledge-api' | 'knowledge-worker'): void {
  if (!process.env.OTEL_EXPORTER_OTLP_ENDPOINT) return;
  // 送れなかったことを、ほかのログと同じ形で残す
  const logger = getLogger(['metrics']);
  diag.setLogger(
    {
      error: (message) => logger.error('計測を送れない: {message}', { message }),
      warn: (message) => logger.warn('計測の警告: {message}', { message }),
      info: () => {},
      debug: () => {},
      verbose: () => {},
    },
    DiagLogLevel.WARN,
  );
  metrics.setGlobalMeterProvider(
    new MeterProvider({
      resource: resourceFromAttributes({
        'service.name': service,
        'service.instance.id': hostname(),
      }),
      readers: [
        new PeriodicExportingMetricReader({
          exporter: new OTLPMetricExporter(),
          exportIntervalMillis: EXPORT_INTERVAL_MS,
        }),
      ],
    }),
  );
}

export const getMeter = () => metrics.getMeter('knowledge');
