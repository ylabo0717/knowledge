/** ファイルの中の、続いた一部。start から end まで（end も含む） */
interface Span {
  start: number;
  end: number;
}

/** ストレージから 1 回に読む大きさ（バイト） */
export const PIECE_BYTES = 1024 * 1024;

/**
 * 送るファイルの中身。全体をメモリーに置くと、受け取る側が途中で止めた応答の数だけ、大きなファイルがたまる。そのため、受け取る側が
 * 求めるたびに PIECE_BYTES ずつ読む。ストレージから流したままにしないのは、止まった応答がストレージへの接続をふさぐため
 */
export interface FileBody {
  size: number;
  /** 中身を先頭から順に返す。呼ぶたびに先頭から読み直す */
  pieces: () => AsyncGenerator<Uint8Array>;
}

/** span の部分の中身。読めないことが応答を始める前に分かるよう、最初の分はここで読む */
export async function openFileBody(
  read: (span: Span) => Promise<Uint8Array>,
  { start, end }: Span,
  pieceBytes = PIECE_BYTES,
): Promise<FileBody> {
  const readFrom = (from: number) =>
    read({ start: from, end: Math.min(from + pieceBytes - 1, end) });
  const first = await readFrom(start);
  return {
    size: end - start + 1,
    pieces: async function* () {
      yield first;
      for (let from = start + pieceBytes; from <= end; from += pieceBytes) {
        yield await readFrom(from);
      }
    },
  };
}
