# knowledge での作業

作業を始める前に、リポジトリ直下の [CLAUDE.md](./CLAUDE.md) を最後まで読み、開発・検証・プルリクエストの決まりに従う。

## Codex での開発

Claude Code 専用の `/simplify`、`/code-review`、`/security-review` は、Codex では以下の手順で実施する。この 3 つの実行方法は本書を優先する。記録名は共通で、PR の自動レビューも従来どおり受ける。

1. `git status --short` で既存の変更を確認し、`git fetch origin main` で比較元を更新する。`pnpm install --frozen-lockfile` で依存関係と Git フックを入れる。
2. 機能を足すか改善するとき、画面や操作を変えるときは、案を決める前に [調査の手順](./.claude/skills/research/SKILL.md) に従って調べる。
3. 製品コードを変えるときは、実装前に [形式検証の手順](./.claude/skills/formal-verification/SKILL.md) を読み、対象の約束を検査に書く。振る舞いを変えるときは失敗するテストから始める。
4. 実装してテストを通し、[実機での検証手順](./.claude/skills/verify-knowledge/SKILL.md) の該当項目を確かめる。今回の変更だけをコミットする。レビューの記録はコミット後に行う。

## コミット後の見直し

`git diff origin/main...HEAD` を対象に、次の順で必要な見直しを行う。`node scripts/review-gate.mjs results` で記録が足りない種類とファイルを確認できる。未コミットの変更は表示されない。

1. **調査（`research`）**　製品か画面を変えると求められる。[調査の手順](./.claude/skills/research/SKILL.md) に従い、見たものの数と決めたことを `- 全体: 調査（…）` と記録する。不具合の修正や内部の整理など、調べなくてよい変更だけ、`- 全体: 対象外（理由）` と記録する。
2. **使い方（`manual`）**　製品を変えて「使い方」（`packages/manual/pages`）を変えていないと求められる。使う人から見て、できることが増えたか、操作や結果が変わったなら、[書き方](./.claude/skills/verify-knowledge/features/help.md#ページを書く) に従って日英のページを足すか直す。何も変わらないときだけ、`- 全体: 対象外（理由）` と記録する。
3. **日本語（`yomiyasu`）**　画面・メール・「使い方」の日本語を変えたら、`node scripts/review-gate.mjs wording` の出力を [用語の決まり](./.claude/skills/wording/SKILL.md) と yomiyasu スキルで見直す。
4. **日英（`translation`）**　`node scripts/review-gate.mjs translation` が、日本語と英語の片方だけを変えた所を出したら、もう片方も直す。意味が変わらない直しだけ、`対象外（理由）` と記録する。
5. **デザイン（`design`）**　`apps/web` の画面の tsx・css を変えたら、画面を開き、[design スキル](./.claude/skills/design/SKILL.md) の「目で見て確かめること」に 1 つずつ答える。
6. **整理（`simplify`）**　変更箇所と重なる既存処理を読み、重複、不要な分岐や抽象化、使われなくなった処理を取り除く。整理したら振る舞いが変わらないことをテストで確かめ、整理だけをコミットする。
7. **形式検証（`formal-verification`）**　実装前に用意した検査を最終コードで実行し、検査の抜けを調べる。ファイルごとに検証範囲か対象外の理由を、形式検証の手順に従って記録する。
8. **コードレビュー（`code-review`）**　Codex CLI が使えるときは `codex review --base origin/main` を実行する。使えないときは Codex が直接差分をレビューする。どちらでも [REVIEW.md](./REVIEW.md) の「差分の外も読んで確かめるもの」を一つずつ照合し、呼び出し元、テスト、失敗時の挙動まで確認する。指摘は該当箇所と再現条件で判断する。
9. **セキュリティレビュー（`security-review`）**　別の工程として [SECURITY.md](./SECURITY.md) の想定に沿い、変更した入力がどこで検証され、誰の権限で何を読み書きし、応答やログに何が出るかを追う。問題を直したら再検査する。main に残る未修正の脆弱性は依頼者に会話でのみ報告する。

## 記録と push

見直しごとに結果を別のファイルに書く。保存先は Git の管理外にある `.verify/` などを使う。`- ファイルパス: 確かめた内容と結果` の形で、実際に確認したことを 1 行ずつ書く。`全体` が求められたら、変更の組み合わせを見直して結果を書く。

作業ツリーが空の状態で、各工程の終了後に `node scripts/review-gate.mjs record <記録名> <結果ファイル>` を実行する。修正をコミットしたら、前の工程に戻って影響箇所を確認し直し、不足する記録を更新する。未実施の項目を記録したり、フックを飛ばしたりしない。

pre-push は `CODEX_THREAD_ID` または `CODEX_SESSION_ID` があると、PR 作成後も送信する各ブランチのコミットに必要な記録を検査する。文書だけの変更は、日英の片方だけを変えたときを除いて対象外。ブランチの削除も対象外。push 前に必ず次を確認する。

```bash
git status --short
node scripts/review-gate.mjs results
pnpm check
```

未コミットの変更や不足する記録がある場合、または検査に失敗した場合は push しない。解決できなければ、未完了の工程と理由を依頼者に伝える。PR はドラフトで作成し、Codex で見直したことを明記して `results` の出力を説明に貼る。以降は CLAUDE.md の「プルリクエストの流れ」に従う。
