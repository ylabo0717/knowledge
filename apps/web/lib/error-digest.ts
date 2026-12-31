/** サーバーのログと突き合わせる番号。ブラウザーで起きたエラーや、Error でないものにはない */
export const errorDigest = (error: unknown): string | undefined =>
  error instanceof Error && 'digest' in error ? String(error.digest) : undefined;
