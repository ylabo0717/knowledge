import { BlockList, isIP } from 'node:net';

/**
 * 知らせを送ってはいけないアドレス。登録できるのは管理者だけだが、ジョブ処理の動く機械の中や、機械の情報を返すアドレスを
 * 叩く入口にしない。プライベートアドレス（10/8・172.16/12・192.168/16・fc00::/7）は、同じネットワークの別のシステムへ知らせるための機能なので許す
 */
const refused = new BlockList();
// 未指定。つなぐと自分自身に届く
refused.addSubnet('0.0.0.0', 8);
refused.addAddress('::', 'ipv6');
refused.addSubnet('127.0.0.0', 8);
refused.addAddress('::1', 'ipv6');
// リンクローカル。クラウドの機械の情報（169.254.169.254）もここにある
refused.addSubnet('169.254.0.0', 16);
refused.addSubnet('fe80::', 10, 'ipv6');
// クラウドの機械の情報の IPv6 のアドレス。fc00::/7 の中にあるので名指しする
refused.addAddress('fd00:ec2::254', 'ipv6');
// マルチキャストとブロードキャスト
refused.addSubnet('224.0.0.0', 4);
refused.addAddress('255.255.255.255');
refused.addSubnet('ff00::', 8, 'ipv6');

/** 知らせを送ってよいアドレスか。IPv6 の形で書いた IPv4（::ffff:127.0.0.1）は IPv4 として調べ、読めないものには送らない */
export function isDeliverableAddress(address: string): boolean {
  const version = isIP(address);
  return version !== 0 && !refused.check(address, version === 6 ? 'ipv6' : 'ipv4');
}
