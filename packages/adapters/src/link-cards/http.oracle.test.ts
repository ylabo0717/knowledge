import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { HttpLinkPageReader } from './http.js';

/** 転送の先。つなぐのは page と missing だけ */
const ends = {
  page: '題',
  missing: 'HTTP_404',
  ftp: 'ADDRESS_NOT_ALLOWED',
  port: 'ADDRESS_NOT_ALLOWED',
  address: 'ADDRESS_NOT_ALLOWED',
  name: 'ADDRESS_NOT_ALLOWED',
  host: 'HOST_NOT_ALLOWED',
  excluded: 'HOST_EXCLUDED',
} as const;
type End = keyof typeof ends;

oracleProperty({
  id: 'link-page-redirects',
  owns: [
    'src/link-cards/http.ts#HttpLinkPageReader.get',
    'src/link-cards/http.ts#HttpLinkPageReader.refusal',
  ],
  law: {
    statement:
      '転送を 3 回まで追い、何回目の先でも、種類・ポート・アドレス・運用者の許すホスト・管理者の除いたサイトを、つなぐ前に確かめ直す。許さない先には 1 度もつながない。',
    authority: 'HttpLinkPageReader のコメント',
    limits: '1 台のサーバーの中の転送。許すアドレスは 127.0.0.1 だけにして試す。',
  },
  histories: (Object.keys(ends) as End[]).flatMap((end) =>
    [0, 1, 2, 3, 4, 5].map((hops) => ({ end, hops })),
  ),
  label: ({ end, hops }) => `${hops} 回の転送 → ${end}`,
  model: ({ end, hops }) => {
    const reached = hops <= 3 && (end === 'page' || end === 'missing');
    return [hops > 3 ? 'TOO_MANY_REDIRECTS' : ends[end], Math.min(hops, 4) + (reached ? 1 : 0)];
  },
  driver: async ({ end, hops }, observe) => {
    let received = 0;
    const server = createServer((req, res) => {
      received++;
      const left = Number(req.url?.slice(1));
      if (left > 0) res.writeHead(302, { location: left === 1 ? last : `/${left - 1}` }).end();
      else if (req.url === '/page') res.setHeader('content-type', 'text/html').end('<title>題');
      else res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const last = {
      page: '/page',
      missing: '/missing',
      ftp: 'ftp://127.0.0.1/page',
      port: 'http://127.0.0.1:1/page',
      address: `http://127.0.0.2:${port}/page`,
      name: `http://localhost:${port}/page`,
      host: `http://refused.example.com:${port}/page`,
      excluded: `http://excluded.example.com:${port}/page`,
    }[end];
    let asked = 0;
    const reader = new HttpLinkPageReader({
      outbound: { allows: (url) => !url.includes('refused') },
      // localhost は 127.0.0.1 を指すので、2 度目からは断って、名前で指しても確かめ直すことを見る
      isAllowed: (address) => address === '127.0.0.1' && !(end === 'name' && asked++ >= hops),
      isAllowedPort: (written) => written === String(port),
    });
    try {
      const first =
        hops === 0
          ? new URL(last, `http://127.0.0.1:${port}`).href
          : `http://127.0.0.1:${port}/${hops}`;
      const result = await reader.read(first, (url) => !url.includes('excluded'));
      observe('結果', [result.kind === 'page' ? result.title : result.reason, received]);
    } catch (error) {
      observe('結果', { error: String(error) });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
  check: (_, trace, expected) =>
    differs('結果', '結果とつないだ数', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '転送先を確かめない',
      history: { enumerated: '1 回の転送 → address' },
      law: '結果とつないだ数',
      corrupt: () => [{ checkpoint: '結果', value: ['題', 2] }],
    },
  ],
});
