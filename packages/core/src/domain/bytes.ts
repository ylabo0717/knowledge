/** at からの length バイトを、上の桁から並んだ整数として読む。範囲の外（途中で切れたファイル）を読むと NaN になる */
export function uint(bytes: Uint8Array, at: number, length: number): number {
  let value = 0;
  for (let i = 0; i < length; i++) value = value * 0x100 + (bytes[at + i] ?? Number.NaN);
  return value;
}
