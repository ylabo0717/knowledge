import { createHash } from 'node:crypto';
import type { SecretScan, SecretScanner } from '@knowledge/core';

/** 覚える本文の数。1 件はハッシュ（64 文字）だけなので、上限まで覚えても数 MB */
const MAX_ENTRIES = 10_000;

/**
 * 最後まで調べて何も見つからなかった本文を覚え、同じ本文を調べ直さない検査器。検査は 1 人に 1 件ずつなので、
 * 「最近の下書き」を開くたびに変わっていない下書きを調べ直すと、同じ人の公開が待たされる。
 * 覚えるのは本文の SHA-256 だけ。見つかった本文は、結果の抜粋に本文の一部が入り、1 件で数 MB にもなりうるので覚えない。
 * 調べきれなかったことと失敗も覚えず、次に調べ直す。
 * ルールはアプリと一緒に配り、変わればプロセスごと入れ替わって覚えたものも消えるので、鍵にルールの版は入れない
 */
export class CachedSecretScanner implements SecretScanner {
  /** 何も見つからなかった本文のハッシュ。使った順に並べ、先頭がいちばん長く使っていない */
  private readonly clean = new Set<string>();

  constructor(
    private readonly scanner: SecretScanner,
    private readonly maxEntries = MAX_ENTRIES,
  ) {}

  async scan(text: string, requestedBy: string | null): Promise<SecretScan> {
    const key = createHash('sha256').update(text).digest('hex');
    if (this.clean.has(key)) {
      this.remember(key);
      return { findings: [], complete: true };
    }
    const result = await this.scanner.scan(text, requestedBy);
    if (result.complete && result.findings.length === 0) this.remember(key);
    return result;
  }

  private remember(key: string): void {
    this.clean.delete(key);
    this.clean.add(key);
    const [oldest] = this.clean;
    if (this.clean.size > this.maxEntries && oldest !== undefined) this.clean.delete(oldest);
  }
}
