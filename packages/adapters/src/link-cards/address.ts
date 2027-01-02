import { BlockList, isIP } from 'node:net';

/**
 * リンク先のページを読みに行ってよいアドレス。公開されたインターネットのものだけにする。
 * URL はノートを書ける人ならだれでも書けるので、管理者だけが登録する Webhook（webhooks/address.ts）と違い、プライベートアドレスも断る。
 * 許すと、DB やストレージのような内部のサーバーの応答が、カードの題や画像として読めてしまう
 */
const refusedV4 = new BlockList();
// IANA の特別な用途のアドレス（IPv4 Special-Purpose Address Registry）と、マルチキャスト・予約済み
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  refusedV4.addSubnet(net, prefix);
}

// IPv6 は、割り当て済みの公開の範囲だけを許す。IPv4 を埋め込んだもの（::ffff:・64:ff9b::）は範囲の外なので、どれも断る
const publicV6 = new BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
const refusedV6 = new BlockList();
// 特別な用途（Teredo など）、文書用、IPv4 を埋め込む 6to4
refusedV6.addSubnet('2001::', 23, 'ipv6');
refusedV6.addSubnet('2001:db8::', 32, 'ipv6');
refusedV6.addSubnet('2002::', 16, 'ipv6');
refusedV6.addSubnet('3fff::', 20, 'ipv6');

export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4:
      return !refusedV4.check(address);
    case 6:
      return publicV6.check(address, 'ipv6') && !refusedV6.check(address, 'ipv6');
    default:
      return false;
  }
}
