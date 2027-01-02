import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { isPublicAddress } from './address.js';

const v4 = (text: string) => text.split('.').reduce((n, part) => n * 256n + BigInt(part), 0n);
const textV4 = (n: bigint) => [24n, 16n, 8n, 0n].map((bits) => (n >> bits) & 255n).join('.');
/** 省略のない 8 つ組の IPv6 を読む */
const v6 = (groups: number[]) => groups.reduce((n, group) => n * 65536n + BigInt(group), 0n);
const textV6 = (n: bigint) =>
  Array.from({ length: 8 }, (_, i) => ((n >> BigInt(112 - i * 16)) & 0xffffn).toString(16)).join(
    ':',
  );
const top = (first: number, second = 0) => v6([first, second, 0, 0, 0, 0, 0, 0]);

/** 断る IPv4 の範囲（始め、終わり）。IANA の Special-Purpose Address Registry と、マルチキャスト・予約済み */
const refused4: [bigint, bigint][] = (
  [
    ['0.0.0.0', '0.255.255.255'],
    ['10.0.0.0', '10.255.255.255'],
    ['100.64.0.0', '100.127.255.255'],
    ['127.0.0.0', '127.255.255.255'],
    ['169.254.0.0', '169.254.255.255'],
    ['172.16.0.0', '172.31.255.255'],
    ['192.0.0.0', '192.0.0.255'],
    ['192.0.2.0', '192.0.2.255'],
    ['192.88.99.0', '192.88.99.255'],
    ['192.168.0.0', '192.168.255.255'],
    ['198.18.0.0', '198.19.255.255'],
    ['198.51.100.0', '198.51.100.255'],
    ['203.0.113.0', '203.0.113.255'],
    ['224.0.0.0', '255.255.255.255'],
  ] as const
).map(([from, to]) => [v4(from), v4(to)]);
/** 許す IPv6 の範囲。2000::/3 から、特別な用途・文書用・6to4 を除いた残り */
const allowed6: [bigint, bigint][] = [
  [top(0x2000), top(0x2001) - 1n],
  [top(0x2001, 0x200), top(0x2001, 0xdb8) - 1n],
  [top(0x2001, 0xdb9), top(0x2002) - 1n],
  [top(0x2003), top(0x3fff) - 1n],
  [top(0x3fff, 0x1000), top(0x4000) - 1n],
];
const within = (ranges: [bigint, bigint][], n: bigint) =>
  ranges.some(([from, to]) => from <= n && n <= to);

const edges = (ranges: [bigint, bigint][], max: bigint) => [
  ...new Set(
    ranges
      .flatMap(([from, to]) => [from - 1n, from, (from + to) / 2n, to, to + 1n])
      .concat(0n, max)
      .filter((n) => n >= 0n && n <= max),
  ),
];

const histories = [
  ...edges(refused4, 2n ** 32n - 1n).map((n) => ({
    address: textV4(n),
    allowed: !within(refused4, n),
  })),
  ...edges(allowed6, 2n ** 128n - 1n).map((n) => ({
    address: textV6(n),
    allowed: within(allowed6, n),
  })),
  // IPv4 を埋め込んだ IPv6 は、公開の IPv4 でも断る。よく使うプライベート・リンクローカルの IPv6 も
  ...['::ffff:127.0.0.1', '::ffff:8.8.8.8', '::127.0.0.1', '::1', '::', '64:ff9b::a00:1'].map(
    (address) => ({ address, allowed: false }),
  ),
  ...['fc00::1', 'fe80::1', 'fe80::1%eth0', 'ff02::1', 'localhost', '127.1', '', '8.8.8.8 '].map(
    (address) => ({ address, allowed: false }),
  ),
];

oracleProperty({
  id: 'link-page-address',
  owns: ['src/link-cards/address.ts#isPublicAddress'],
  law: {
    statement:
      'つなぐのは、公開されたインターネットのアドレスだけ。自分自身・内部・リンクローカル・特別な用途の範囲は、どの書き方でも、端の 1 つまで断る。公開のアドレスは、断る範囲のすぐ隣でもつなぐ。',
    authority: 'refusedV4 と publicV6 のコメント（IANA の Special-Purpose Address Registry）',
    limits:
      '範囲ごとに、両端とそのすぐ外と中央。公開のアドレスが内部のサーバーを指す構成は見分けられない。',
  },
  histories,
  label: ({ address }) => JSON.stringify(address),
  model: ({ allowed }) => allowed,
  driver: ({ address }, observe) => observe('許す', isPublicAddress(address)),
  check: (_, trace, expected) =>
    differs('許す', 'つなぐアドレス', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '自分自身につなぐ',
      history: { enumerated: '"::1"' },
      law: 'つなぐアドレス',
      corrupt: () => [{ checkpoint: '許す', value: true }],
    },
  ],
});
