---

name: verify-autosave
description: 書く画面の自動保存と公開（apps/web/lib/autosave.ts の状態遷移）に触れる変更をしたときに使う。保存・公開・食い違い・別の下書きに残す・読み直し・交代で書く処理か、その要求への API の答え方を変えたら、起こりうる順番をすべてたどる検査（TanStack Oracles）を走らせ、書いたものが消えないか、画面が「保存済み」「公開しました」と嘘を言わないかを確かめる。
---

# 書く画面の自動保存の検証

書く画面の状態遷移（`apps/web/lib/autosave.ts` の `transition`）を、偽物のサーバー・通信・ほかの画面・ほかの人とつなぎ、割り込みの順番を、決めた手数まですべてたどる。画面の側はモデルに写さず、本物のコードを動かす。サーバーが版の約束を守ることは verify-revision-sessions スキルの範囲で、ここでは守られているものとする。

## 確かめている約束

`apps/web/lib/autosave.oracle.test.ts` の `LAWS` が、順番をすべてたどる検査の正本。

| 名前                         | 約束                                                                                                                                   | 破れたときの害                                                           |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 入力を失わない               | 手元の内容が入力のほかで替わるのは、一度はサーバーに届いた内容か、「最新の内容を読み込む」を押したときの内容だけ。                     | 書いた文章が、知らないうちに消える。                                     |
| 保存済みは本当               | 「保存済み」と出すか、タブを閉じるときに確かめないなら、サーバーに手元と同じ内容がある。                                               | 保存できたと思って閉じた文章が、残っていない。                           |
| 付いている関係は本当         | 「保存済み」と出すなら、付いているとして見せる関係も、サーバーにあるとおり。                                                           | 外したはずの関係が付いたまま公開される。                                 |
| 外す操作を失わない           | 外すと選んだ関係が付いたままなら、外せなかったと知らせずに「保存済み」と出さない。                                                     | 外す操作が届かなくても気づけず、関係が付いたまま公開される。             |
| 付ける操作を失わない         | 付けようとした関係が付いていなければ、付けられなかったと知らせずに「保存済み」と出さない。                                             | 付ける操作が届かなくても気づけず、関係のないまま公開される。             |
| 反映したは本当               | 修正提案を「反映した」と告げたなら、その案を反映した本文が、一度はサーバーに届いている。                                               | 取り込んだと思った修正が、下書きに入っていない。                         |
| 反映を書き戻さない           | 修正提案を反映したあと、何も書いていないのに、反映する前の内容で上書きしない。                                                         | 取り込んだ修正が、知らないうちに元に戻る。                               |
| 採用を失わない               | 関係の提案を採用すると選び、その関係が付いていないのに、採用できなかったか確認できなかったと知らせずに「保存済み」と出さない。         | 付けたつもりの関係が付かないまま、公開してしまう。                       |
| 食い違いは本当               | ほかで書かれていないのに、自分の保存と食い違ったとして止めない。                                                                       | ありもしない「ほかの画面の更新」との二択を迫られ、選び間違えると消える。 |
| 見ていない内容を上書きしない | 更新で上書きするのは、この人が書いたか、画面で見た内容だけ。                                                                           | ほかの画面やほかの人の書いたものを、気づかずに消す。                     |
| 書き込みは一度に1つ          | 保存か公開の結果を待つ間に、次の保存か公開を送らない。                                                                                 | 自分の要求どうしが食い違う。                                             |
| 同じ鍵で違うノートを作らない | 作れたか分からない作成は、同じ内容で送り直す。                                                                                         | サーバーに断られ続け、新しいノートを保存できない。                       |
| 確かめた内容だけを公開する   | 公開を送るのは、確定を押したときに見せていた内容・公開先・秘密情報の警告のとおりのときだけ。確定 1 回で送るのは 1 回まで。             | 見せるつもりのない文章や秘密情報が、ほかの人に見える。                   |
| 公開できたは本当             | 「公開した」と告げた版の内容は、確定した内容と同じ。                                                                                   | 公開されていないのに、公開したと思い込む。                               |
| 別の下書きに残したは本当     | 「残した」と見せているなら、手元の内容をその下書きに残してある。                                                                       | 残したつもりで読み込みを選び、書いた文章が消える。                       |
| 行き止まりにならない         | どの状態からも、通信が通れば、保存し終えるか、（ほかで書かれていれば）どちらを残すか選ぶか、ほかの人の編集が終わるのを待つ所まで進む。 | 「保存中」のまま、いつまでも保存されない。                               |

画面のコードが例外を投げたときも「例外を投げない」として落ちる。

## この変更が対象か

次のどれかを変えたら走らせる。

| ファイル                                                            | 対象                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web/lib/autosave.ts`                                          | `transition` と、そこから呼ぶ関数、`statusLabel`・`shownStatus`・`confirmLeave`・`canOpenPublish`・`canPublish`・`secretsToConfirm`・`forkKeepsDraft`。本物を動かす                                                                                                                                                     |
| `apps/web/lib/co-editing.ts`                                        | `lookedEvent`・`openedAutosave`。本物を動かす                                                                                                                                                                                                                                                                           |
| `apps/web/lib/save-events.ts`、`apps/web/app/notes/note-editor.tsx` | API の答えをイベントにする所（`createdEvent`・`updatedEvent`・`relationsChangedEvent`・`suggestionAppliedEvent`・`refusedEvent`・`send`）と、「最新の内容を読み込む」「いまの下書きを読む」の読み始めと届いたとき（`loadLatest`、画面がまた出たときの effect）。`autosave-world.ts` の `receive`・`happen` に写してある |
| `apps/web/app/notes/note-suggestions.tsx`                           | 一覧のほうが新しいときに下書きを読んで合わせる所（`catchUp`）。`happen` の「いまの下書きを読み始める」に写してある                                                                                                                                                                                                      |
| `apps/web/app/notes/publish-dialog.tsx`                             | 確認を開く・公開中の版を読む・確定する所（`openChange`・`useBase`・`Confirming` の `confirm` と `onRefresh`）。`happen` に写してある                                                                                                                                                                                    |
| `packages/core/src/usecases/notes.ts`                               | `createNote`（同じ鍵の送り直し）・`updateNote`・`publishNote`・`takeOverEditing` が、何を照合し、何を返すか。`receive` と `happen` に写してある                                                                                                                                                                         |
| `packages/core/src/usecases/suggestions.ts`                         | `applySuggestion` が、何を照合し、もう反映した案に何を返すか。`receive` に写してある                                                                                                                                                                                                                                    |
| `packages/core/src/usecases/relations.ts`                           | `changeRelations` が、何を照合し、もうない関係を外すときと、もう付いている関係を付けるときに何を返すか。`receive` に写してある                                                                                                                                                                                          |

**同期したコミット: `59cf7f0`**（このコミットの上のコードを、`autosave-world.ts` が表していることを確かめた）

このコミットのあとに対象が変わったかは、次で分かる。何か出たら、その差分を `autosave-world.ts` と突き合わせる。

```bash
git diff --stat 59cf7f0 -- apps/web/lib/autosave.ts apps/web/lib/co-editing.ts apps/web/lib/save-events.ts apps/web/app/notes/note-editor.tsx apps/web/app/notes/note-suggestions.tsx apps/web/app/notes/publish-dialog.tsx packages/core/src/usecases/notes.ts packages/core/src/usecases/relations.ts packages/core/src/usecases/suggestions.ts
```

同期したコミットは、変わったコードを `autosave-world.ts` が表していると確かめてから進める。走らせて通っただけでは進めない。

## 操作ごとに確かめること

`apps/web/lib/autosave-actions.oracle.test.ts` は、全探索では区別しない操作後の状態や次の要求も照合する。`apps/web/lib/testing/` に、開始時の状態、操作列、最後に期待する項目をセットで置く。

- `autosave-saves.ts` は離れるときの保存と確認、保存中の追記、応答を失った更新、関係を付け外しできるときと、できなかったときの知らせ、修正提案を反映できるときと、断られたときの本文を調べる。
- `autosave-conflicts.ts` は競合した原稿の退避、上書き、読み込み中の追記、編集の引き継ぎを調べる。
- `autosave-publication.ts` は公開先の再確認、秘密情報の警告、応答を失った後にどの版を公開済みと示せるかを調べる。
- `autosave-requests.ts` は公開時に送る内容、画面を離れるときの追記の保存、前の公開の応答が遅れたときの扱いを調べる。
- `autosave-retry.ts` は新規作成、応答が届かなかった後の再送、引き継ぎ中の再読込を調べる。

別の検査では状態の組み合わせを調べる。`autosave-editors.oracle.test.ts` は古い応答で共同編集者が戻らないこと、`autosave-logout.oracle.test.ts` は添付と未保存の編集があるときのログアウト、`autosave-access.oracle.test.ts` は公開の可否、秘密情報の警告と公開先の変更を扱う。

- `autosave-navigation.oracle.test.ts` は作成の応答と移動先の組み合わせで、別のノートの URL を書き換えないことを確かめる。
- `autosave-attachments.oracle.test.ts` は、本文に入っていない添付が残っている間、画面の状態が「保存済み」にならないことを、保存の状態と添付の数の組み合わせで確かめる。
- `autosave-draft.oracle.test.ts` は原稿の写し、開いた直後の保存状態、保存までの待ち時間とタグの比較を調べる。

操作の途中でも守るべき約束は、その手を最後にした例を足す。期待する値は仕様から決め、実装の戻り値から作らない。画面で押せなくても、遅れて届いた応答や二重の要求を状態遷移が無視することも調べる。

## 走らせる

```bash
pnpm --filter @knowledge/web exec vitest run --config vitest.oracle.config.ts lib/autosave
```

10 秒ほどで終わり、すべて通れば正常。`pnpm test` と CI にも含まれる。乱数は使わないので、結果は毎回同じになる。

- 場面の名前のテスト（「既存のノートを、ほかの画面と書く」など）: 本物のコードで、その場面の手（`SCOPES` の `moves`）を `depth` 手まで、起こりうる順番のすべてで動かし、約束が破れないか。
- `reach`: 食い違い・公開・引き継ぎなど、確かめたい場面（`REACH`）に実際に入ったか。落ちたら、何も確かめずに通っている。
- `calibration: …`: 決まりを 1 つ外した版で、対応する約束がちゃんと破れるか。通らなくなったら、照合が何も見なくなっている。
- `determinism`: 2 度動かして同じ結果になるか。

### 変えた行に誤りを入れて、見つかるかを調べる

`autosave.ts` を変えたら、続けて走らせる。Oracles の `oracle-gaps` が、main から変えた行に 1 か所ずつ誤りを入れ、上の検査が落ちるかを調べる（ファイルは書き換えない）。コミットしていない変更も調べる。5 行ほどの変更で 1 分かかり、変えた行が多いほど延びる。

```bash
WEB_ORACLE_SUITE=autosave pnpm --filter @knowledge/web exec oracle-gaps --package . --config vitest.oracle.config.ts --source lib/autosave.ts --diff-base origin/main --seed 1 --out /tmp/autosave-gaps
```

`gap` の行が、見つけられなかった誤り。読み方は [formal-verification](../formal-verification/SKILL.md) の 4。順番をたどる検査では、足りない手は `moves`、手数は `depth`、内容は `CONTENTS`、照合に渡す事実は `Fact` に足す。下の「範囲外」のうち個別にも照合しない処理と、約束に関わらない変更は、`autosave.test.ts` で確かめる。

検査だけを変えたときは `--diff-base origin/main` を外して全体を調べる。前後の `results.json` の `results` を `key` で対応させ、見逃しが `killed` になったかを確かめる。対象外への移動は検出に数えない。

### 以前検出した変異を追跡する

`apps/web`、`packages/contract`、検査環境や検出基準を変える PR と、週次・手動実行では、以前検出した変異を個別に照合する。検出できなくなった場合も、式の変更などで変異自体が消えた場合も CI は落ちる。PR では、検出基準にある変異だけを `以前検出した変異` のジョブに分けて調べる。結果は `oracle-known-*` にある。検出基準にない変異も含めた全件は、週次と手動の実行で調べる（自動保存は `oracle-1`、編集画面は `oracle-2`）。

```bash
WEB_ORACLE_SUITE=autosave pnpm --filter @knowledge/web exec oracle-gaps --package . --config vitest.oracle.config.ts --source lib/autosave.ts --seed 1 --out /tmp/autosave-all
node scripts/autosave-baseline.mjs scripts/autosave-baseline.json < /tmp/autosave-all/results.json
```

落ちたジョブと同じ分だけを手元で調べるときは、分けた番号を渡す。

```bash
# CI と同じ分け方になるよう、main の基準も渡す。編集画面では --editor と scripts/editor-baseline.json、WEB_ORACLE_SUITE=other に変える
git show origin/main:scripts/autosave-baseline.json > /tmp/previous.json
shard=(--shard 1/2 scripts/autosave-baseline.json /tmp/previous.json)
node scripts/autosave-baseline.mjs --select "${shard[@]}" > /tmp/selected && mapfile -d '' -t selected < /tmp/selected
WEB_ORACLE_SUITE=autosave pnpm --filter @knowledge/web exec oracle-gaps --package . --config vitest.oracle.config.ts "${selected[@]}" --seed 1 --contexts 3 --out /tmp/autosave-shard
node scripts/autosave-baseline.mjs "${shard[@]}" < /tmp/autosave-shard/results.json
```

見逃しは検査を直す。実装変更で式が消えた場合は、対応する新しい式の検出結果と、同じ約束を引き続き確かめていることを確認する。新しい検出を固定するときも、次の手順で差分を確認してから基準を更新する。PR では変更前の基準にある変異が実装に残る限り、基準から外せない。

```bash
node scripts/autosave-baseline.mjs --record < /tmp/autosave-all/results.json > /tmp/autosave-next.json
node scripts/autosave-baseline.mjs /tmp/autosave-next.json scripts/autosave-baseline.json < /tmp/autosave-all/results.json
diff -u scripts/autosave-baseline.json /tmp/autosave-next.json
```

編集画面では次のように 2 ファイルをまとめて調べる。基準の更新時も `--editor` を付ける。時間切れが出た場合は、同時に走る検査を減らして再測定する。

```bash
WEB_ORACLE_SUITE=other pnpm --filter @knowledge/web exec oracle-gaps --package . --config vitest.oracle.config.ts --source app/notes/note-editor.tsx,lib/editor-session.ts --seed 1 --contexts 2 --out /tmp/editor-all
node scripts/autosave-baseline.mjs --editor scripts/editor-baseline.json < /tmp/editor-all/results.json
node scripts/autosave-baseline.mjs --editor --record < /tmp/editor-all/results.json > /tmp/editor-next.json
node scripts/autosave-baseline.mjs --editor /tmp/editor-next.json scripts/editor-baseline.json < /tmp/editor-all/results.json
diff -u scripts/editor-baseline.json /tmp/editor-next.json
```

### 編集画面で判定できなかった変異を通常のテストで確かめる

`not-judged` は、観測値の変化を照合で誤りと判定できなかったもの。同じ履歴が並んでも、すべて同じ原因とは限らない。手元で作った全件結果から、実装の変異だけを抜き出す。

```bash
jq -c '.results[] | select(.source == "app/notes/note-editor.tsx" and (.probeGuard | not) and .outcome == "survived" and .class == "not-judged") | {key, line, operator, original, replacement}' /tmp/editor-all/results.json
```

1. 検査したコミットの使い捨ての作業ツリーで依存を入れる。次の 3 ファイルがすべて通ることを確かめ、テスト数を控える。対象は編集画面を直接開く通常テスト。対象が増えたら加える。
2. `note-editor.tsx` の該当行と前後の式を確かめ、元の式を 1 か所だけ置き換えて同じテストを走らせる。`field-drop` はプロパティと区切りのコンマを取り除く。毎回その変更だけを戻す。
3. 変異の `key` ごとに、失敗したテスト名と期待値の違いを残す。例外だけで止まった場合と時間切れは区別する。終了コードが失敗なら、テスト数がすべて成功でも未処理の例外を調べる。構文が壊れた場合は変異の入れ方を直して再実行する。
4. 同じ件数がすべて通った変異から、原稿の消失・保存先の取り違え・権限外の表示につながる操作を優先して照合に加える。前後で同じ `key` を比べ、通常テストの失敗と Oracle の検出は別に数える。

```bash
pnpm --filter @knowledge/web exec vitest run app/notes/note-editor.test.tsx app/notes/left-editor.test.tsx app/notes/being-edited.test.tsx
```

#### 編集画面で優先して調べた変異を見直す

[通常テストでの測定](https://github.com/ylabo0717/knowledge/pull/331)で使った番号は、そのときの `note-editor.tsx` のもの。行や番号が変わったら式と `key` で探す。検出基準を 396 件にしたとき、原稿・権限・保存に関わる 49 件のうち 41 件は照合で検出した。残り 8 件は次の操作で再検査する。対象から除く設定は加えない。

| 操作                                   | 変異と確認すること                                                                                                                                          |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 共同編集者を変更する                   | M482。編集画面の `VisibilityControl` では共同編集者だけを選ぶため、指定読者の初期値が抜けても表示で区別できなかった。変更後に指定読者が読めるかも確かめる。 |
| 新しいノートと既存のノートを行き来する | M228・M391。画面と URL の切り替わりがずれたとき、別の原稿の印を拾わず、付いていた履歴の情報も消さないかを実ブラウザーで調べる。                             |
| 作成前の URL を保つ                    | M388。作成前に `editPathOnceCreated` を呼んでも遷移先はない。未作成の原稿にも URL を付ける変更があれば見直す。                                              |
| 残した原稿を再表示する                 | M431。`catchUp` が受け取るノートとセッションの ID の有無が食い違う場面を調べる。同じ版で公開範囲が変わる例は別に照合している。                              |
| 表示と非表示を繰り返す                 | M349・M350。古い画面のイベント処理が残っても、保存する入力がなければ送信は増えない。送信中に追記して離れた場合の送信先と本文を調べる。                      |
| 入力欄で Ctrl+S を押す                 | M370。現在の UI SDK は修飾キー付きなら既定で入力中も受け付ける。SDK 更新時は入力欄での即時保存を再確認する。                                                |

編集画面の計測では `WEB_ORACLE_SUITE=other` を指定する。この指定で走る変異検査はすべて、変異ごとの累計上限が 60 秒になる。CI では編集画面の照合に加え、同じジョブの Web の変更行や定期実行の全体検査にも適用する。他のジョブは 10 秒。検出基準の照合時に対象内と対象外の時間切れを別々に表示する。

`timeout` は見逃しと分け、`--contexts 1 --only` に対象の ID を渡して再実行する。対象外の変異にも `detectedOutcome` に時間切れが残ることがある。部分実行の結果は基準の作成には使わない。

### 基準に含めなかった変異の見直し方

1,063 件中 1,017 件を検出した時点の内訳。実装や検査を変えたら全件を走らせ、次の前提を確認する。

- 表示に関する 38 件（`audienceLabel` 6 件、`targetLabel` 18 件、`publicationLabel` 14 件）は対象外。公開先の名前と公開中の版、未公開の変更の表示は `autosave.test.ts` で確かめる。表示から送信や権限を決めるようになったら、結果が変わる操作を照合に加える。
- 警告 6 件は下記の通り。現在の操作列で結果を区別できなかった理由を示す。要修正の表示が残る 2 件は次の節に記す。

| 操作                                   | 警告が残る理由                                                                                                                                                        |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 引き継ぎ（`resumeEditing`）            | 待機状態への代入を外す 2 件。入力がなければ `follow` が待機状態に戻し、同じ版に未保存の入力があれば `startSave` が保存を始める。                                      |
| 引き継ぎで版が進んだ場合               | `reconcile` の `flush` を有効にしても、今の履歴では公開予約がなく、手元の原稿が届いていれば残りの入力がない。以前の更新だけが届いた場合はどちらでも追加の入力を送る。 |
| 新規作成の応答（`created`）            | 作成前には更新を送れないため、結果が不明な更新の一覧は既に空。                                                                                                        |
| 公開成功（`published`）                | 公開先の再確認が必要な間は公開を始められず、公開中の `publicationSeen` も無視するので、再確認を消す前から空。                                                         |
| 公開結果の照合（`publicationChecked`） | `published` があるときだけ `now` の公開範囲を読むので、`?.` を `.` にしても同じ。                                                                                     |

### 競合を解いたときに残る見逃し

次の代入を消す変異は、操作の順番をたどる検査で `not-judged` と出る。今の探索範囲では、代入を消しても返す状態と要求は同じ。競合に入る経路や保存の始め方を変えたら、この前提をもう一度確かめる。

- `overwrite` の `status: IDLE`。続けて呼ぶ `startSave` が、送るときは保存中、送らないときは待機中にする。
- `loadLatest` の `publishWanted: null`。競合に入るときに公開予約を消す。新規作成の応答で競合に入る場合は、まだ公開を予約できない。競合中も新しい公開予約は受け付けない。

## 結果の読み方

落ちると、破れた約束と、そこに至るいちばん短い手順が出る。次は、`loadLatest` から「読んでいる間に書き足していれば、その分を消さない」の 1 行を外したときのもの。

```
「入力を失わない」が破れる（既存のノートを、ほかの画面と書く）:
  1. 「甲」と書く
  2. 入力が止まる（か、ページを離れる）
  3. ほかの画面が「丙」と保存する
  4. 保存か公開がサーバーに届く
  5. 保存か公開の応答が返る
  6. 「最新の内容を読み込む」を押す
  7. 「乙」と書く
  8. 読み込む内容が届く
最後の手で起きたこと: {"move":"読み込む内容が届く","before":"乙","after":"丙","beforeStored":false,…}
```

「甲」「乙」などは `CONTENTS` の内容の名前。最後の行は最後の手の `Fact` で、この例では、一度もサーバーに届いていない「乙」（`beforeStored: false`）が「丙」に替わった。直す間は、出力の `Rerun:` の行（`oracle-replay`）で落ちたテストだけを走らせられる。

手順を 1 行ずつコードに当てはめる。

- **本物のバグ**: どの手順も実際に起こりうる。約束や手を弱めず、手順を画面の言葉で説明して報告する。依頼がなければ製品のコードは直さない。直すときは、同じ手順の回帰テストを `autosave.test.ts` に足す。
- **写し間違い**: 実際には起こらない手順が入っている（押せないボタンを押している、API が返さない答えが返っている）。`autosave-world.ts` を実際のコードに合わせて直し、根拠にした関数をコミットに書く。`autosave.ts` に合わせて直してはいけない。

本物のコードを壊すと、`calibration` も「別の約束が先に破れた」として落ちることがある。まず場面の名前のテストの手順を読む。

「行き止まりにならない」は、その手のあとに通信が通り続けた場合の行き先（`settles`）で判断するので、害が目に見える手順がほかにあれば、そちらを先に出す。

## 意図して変えるとき

1. 新しいイベントを足したら、`Move` と `happen` に手を足し、使う場面の `moves` に入れる。画面でその操作ができない状態では `null` を返す。
2. 新しい要求を足したら、`apply` で通信に載せ、答えを `receive` か `happen` に書く。答えは API の側のコードから写し、`autosave.ts` の期待から逆算しない。
3. 約束を変えるなら、`LAWS`・対応する `calibration`・上の表を、同じプルリクエストで直す。約束を足すときも `calibration` を 1 件足し、落ちることを確かめる。
4. `autosave-world.ts` では良し悪しを判断しない。順番をたどる検査の判断は `LAWS` だけに書く。
5. `depth` を深くしたら時間を測り、1 つの場面を 1 秒以内に収める。深い所を調べたいときは、`prefix` で途中から始める。

この検証が、確かめないまま入った変更でコードとずれたときは、pstack の `/pstack:maintain-formal-verification-skill` で合わせ直す。

## 範囲外

以下は順番の全探索で扱わないもの。画面を離れるときの保存や公開結果の表示などは「操作ごとに確かめること」で個別に照合する。

- 手数と内容は有限。`depth` より長い順番と、`CONTENTS` にない内容は調べていない。場面をまたぐ組み合わせ（交代で書きながら公開するなど）も調べていない。
- 画面 1 つから見る。ほかの画面とほかの人は、サーバーに書くだけの相手として動く。
- 共同編集者の変更（`coEditorsChanged`・`peopleAfterSend`）、公開範囲のダイアログで変えた公開範囲（`audienceChanged`。`autosave-editors.oracle.test.ts` で、保存・公開・読み直しとの順番を調べる）、公開と同時に変える公開範囲と読める人（`Confirmation.audience`）、「情報が古い」の知らせをやめる公開（`clearOutdated`）、この画面の外で変わる、下書きに付いたほかのノートとの関係（`relationIds`・`relationsChanged`。確認が古くなることは `autosave-access.oracle.test.ts`、応答を失った公開は `autosave-publication.ts` で調べる。この画面で外す操作は「付いている関係を外しながら書く」、付ける操作は「関係を付けながら書く」の場面でたどる）、ノートがなくなったときの `discard`。`autosave.test.ts` で確かめる。
- サーバーが、受け付けた内容と違う下書きを成功として返す場合。API はそう答えないので、画面の備えは `autosave.test.ts` で確かめる。
- 公開できないままになること（公開先を確かめ直しても確定できない、公開のわけや結果が画面に出ないなど）と、画面を離れるときに残りの入力をすぐ送ること。確かめるのは、確かめていない内容を公開しないことと、公開したと嘘を言わないことだけ。どちらも `autosave.test.ts` で確かめる。
- 部品の側（保存までの待ち時間、日本語の変換中、画面を離れたあとの見張り `editor-session.ts`、ログアウトの待ち合わせ `logoutStep`、添付の送信）。添付の送り直しは `apps/web/app/notes/resend-uploads.oracle.test.tsx` で確かめる。
- タグの表記と改行のそろえ方（サーバーがそろえて返す内容との比べ方）。内容はどれも、そろえても変わらないものにしてある。
