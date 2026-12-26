import { metrics } from '@opentelemetry/api';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';

/**
 * テストで、記録した計測を読む。計測器を作る前に呼ぶ。
 * read は、計測の名前ごとに、属性と値（分布なら件数）の組を返す
 */
export function recordMetrics() {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  // 決まった間隔では送らせず、read が呼ばれたときだけ集める
  const reader = new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 2 ** 31 - 1 });
  const provider = new MeterProvider({ readers: [reader] });
  metrics.disable();
  metrics.setGlobalMeterProvider(provider);
  return {
    read: async (name: string) => {
      await provider.forceFlush();
      const latest = exporter
        .getMetrics()
        .at(-1)
        ?.scopeMetrics.flatMap((scope) => scope.metrics);
      return (latest?.find((metric) => metric.descriptor.name === name)?.dataPoints ?? []).map(
        ({ attributes, value }) => ({
          attributes,
          value: typeof value === 'number' ? value : value.count,
        }),
      );
    },
    stop: async () => {
      metrics.disable();
      await provider.shutdown();
    },
  };
}
