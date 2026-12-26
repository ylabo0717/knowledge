import { createReaderServer, WorkerContentReader } from '@knowledge/adapters';
import { getLogger, setupLogger } from '@knowledge/logger';
import { logUncaught } from '@knowledge/logger/uncaught';

/**
 * 添付ファイルの中身を読むサーバーの入口。ジョブ処理（main.ts）と同じイメージを、別のコンテナで、環境変数もボリュームも渡さずに動かす
 * （deploy/compose.yaml の reader）。DB・ストレージ・外の何にもつながない
 */
const PORT = 3000;

setupLogger();
const logger = getLogger(['reader']);
logUncaught(logger);

const server = createReaderServer(new WorkerContentReader(), (error) =>
  logger.error('添付ファイルを読めなかった', { error }),
);
server.listen(PORT, () => logger.info('添付ファイルを読むサーバーを起動した'));
// コンテナの最初のプロセスは、自分で終わらない限り強制終了されるまで動き続ける。読みかけのファイルは、ジョブ処理が次の回に読み直す
process.once('SIGTERM', () => process.exit(0));
