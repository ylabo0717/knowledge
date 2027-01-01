// turbo を、利用統計を送らせずに動かす。turbo は、動かした機械の OS やコマンドを開発元へ送る。
// turbo.json では止められず、環境変数は Windows とほかで書き方が違うので、package.json からはこのファイルを通す
import { createRequire } from 'node:module';

process.env.TURBO_TELEMETRY_DISABLED = '1';
createRequire(import.meta.url)('turbo/bin/turbo');
