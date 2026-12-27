// WebKit でも本番と同じ Secure Cookie を使うため、テスト中だけ localhost に HTTPS の入口を置く。
// 証明書と鍵はこのプロセスのメモリーにだけ置く。
import { execFileSync } from 'node:child_process';
import { connect } from 'node:net';
import { createServer } from 'node:tls';

const pem = execFileSync('openssl', [
  'req',
  '-x509',
  '-newkey',
  'rsa:2048',
  '-nodes',
  '-days',
  '1',
  '-subj',
  '/CN=localhost',
  '-keyout',
  '-',
  '-out',
  '-',
]);

createServer({ key: pem, cert: pem }, (client) => {
  const web = connect(3000, 'localhost');
  client.on('error', () => client.destroy());
  web.on('error', () => web.destroy());
  client.on('close', () => web.destroy());
  web.on('close', () => client.destroy());
  client.pipe(web).pipe(client);
}).listen(3443, 'localhost');
