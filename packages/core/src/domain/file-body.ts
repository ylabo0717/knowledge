/** 中身の一部。start から end まで（0 から数えたバイトの位置で、end も含む） */
export interface ByteSpan {
  start: number;
  end: number;
}

/** ストレージから 1 回に読む大きさ（バイト） */
export const PIECE_BYTES = 1024 * 1024;

/** PIECE_BYTES を超えるファイルで、最初に読む大きさ。送る順番を待つ応答が何百あっても、持っている先頭の分でメモリーを使い切らない */
const FIRST_BYTES = 64 * 1024;

/**
 * 送るファイルの中身。全体をメモリーに置くと、受け取る側が途中で止めた応答の数だけ、大きなファイルがたまる。そのため、受け取る側が
 * 求めるたびに PIECE_BYTES ずつ読む。ストレージから流したままにしないのは、止まった応答がストレージへの接続をふさぐため
 */
export interface FileBody {
  size: number;
  /** 中身を先頭から順に返す。呼ぶたびに先頭から読み直す */
  pieces: () => AsyncGenerator<Uint8Array>;
}

/** span の部分の中身。読めないことが応答を始める前に分かるよう、最初の分はここで読む。大きなファイルでは少しだけにする */
export async function openFileBody(
  read: (span: ByteSpan) => Promise<Uint8Array>,
  { start, end }: ByteSpan,
  pieceBytes = PIECE_BYTES,
  firstBytes = FIRST_BYTES,
): Promise<FileBody> {
  const size = end - start + 1;
  const isLarge = size > pieceBytes;
  /** 2 つ目の始まり */
  const second = start + (isLarge ? firstBytes : pieceBytes);
  const readUntil = (from: number, next: number) =>
    read({ start: from, end: Math.min(next - 1, end) });
  let first: Uint8Array | null = await readUntil(start, second);
  const takeFirst = () => {
    const piece = first ?? readUntil(start, second);
    // 続きがあるなら、送り終えた分を最後まで持ち続けない。読み直すときは、もう一度ストレージから読む
    if (isLarge) first = null;
    return piece;
  };
  return {
    size,
    pieces: async function* () {
      yield await takeFirst();
      for (let from = second; from <= end; from += pieceBytes) {
        yield await readUntil(from, from + pieceBytes);
      }
    },
  };
}
