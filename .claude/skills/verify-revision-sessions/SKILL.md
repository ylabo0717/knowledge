---

name: verify-revision-sessions
description: 版の設計（自動保存・編集セッション・版の区切り・AI の書き込み・版の復元・公開・バージョン番号の照合）に触れる変更をしたときに使う。ノート更新 API、公開 API、版の区切りのジョブ、版の復元、sessionCloseReason、notes / note_revisions のセッション列と公開中の版の列を変えたら、すべての実行順を調べる検査を走らせて、版の約束が崩れていないかを確かめる。
---

# 版の設計の検証（編集セッションと版）

同じノートに、2 つのタブ（同じ人のものか、持ち主と共同編集者のもの）、持ち主の AI（トークン経由）、1 分ごとの版の区切りのジョブが、どんな順番で割り込んでも版の約束が崩れないかを、状態をすべて列挙して確かめる。テストが思いつかない割り込みの順番を、上限の範囲内ですべて試す。

## 確かめている性質

| 名前                  | 約束（一文）                                                                                                                                                                                             | 破れたときの害（一文）                                                                                             |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `NoLostHistory`       | 保存された本文は、次の本文に置き換わる前か、セッションが閉じる時点までに、かならず版に残る。                                                                                                             | 編集がどの版にも残らず、版の一覧・版の復元・トークン単位の巻き戻し・版をきっかけにした索引更新から消える。         |
| `NoMixedRevision`     | 1 つの版には、1 人の編集か AI の編集のどちらかしか入らない。                                                                                                                                             | 人と AI の区別（フィードの印、草の数え方、トークン単位の巻き戻し）と、版の作者が壊れる。                           |
| `NoEmptyRevision`     | 版は、まだどの版にも入っていない書き込みがあるときだけ作られる。                                                                                                                                         | 同じ内容の版が二重にでき、草が水増しされ、フィードに同じ内容が二度流れる。                                         |
| `NoLostUpdate`        | 本文を書き換えられるのは、いまの本文を読んだうえで書いた人だけ。                                                                                                                                         | 別のタブや AI の書き込みを、気づかないまま上書きして消す。                                                         |
| `SessionsCloseOnTime` | 区切りのジョブが動いたあと、開いたままのセッションは、止まってから 10 分未満かつ始まってから 60 分未満。                                                                                                 | 版が区切られず、フィード・草・検索の更新が止まる。                                                                 |
| `NoUnseenPublish`     | 「公開する」で公開されるのは、押した人が見ていた下書きだけ。                                                                                                                                             | 別のタブや AI が書いた、本人が見ていない内容をほかの人に見せてしまう。                                             |
| `PublishedIsRevision` | 公開中の内容は、かならずどれかの版。                                                                                                                                                                     | 公開した内容が版の一覧から消え、何を見せたかをたどれない。                                                         |
| `NoUnconfirmedTarget` | 「公開する」で公開した内容が届くのは、押した人が確かめた公開範囲で、差し替えるのは押した人が比べた公開中の版。「変更を反映」で反映した公開範囲が変えるのも、押した人が見ていた公開範囲と公開中の版だけ。 | ほかの画面で公開範囲を広げた・先に公開したことに気づかないまま、想定より広い範囲に追記や公開中の版を見せてしまう。 |

モデルが正しい実装として前提にしている決まり（`Rules`。どれか 1 つでも外すと上の性質が破れることを、テストで毎回確かめている）:

1. `workerClosesInOneTransaction`: 区切りのジョブは、1 つのトランザクションの中で notes の行を押さえ（`FOR NO KEY UPDATE`）、`sessionCloseReason` で判定し直し、その時点の本文で版を作り、セッションを閉じる。読んでから別のトランザクションで閉じると `NoLostHistory` が破れる。
2. `publishOnlyClosesOpenSession`: 「公開する」は、開いているセッションがあるときだけ版を作る。ないのに作ると `NoEmptyRevision` が破れる。
3. `agentClosesHumanSessionFirst`: AI が書く前に、開いている人のセッションを人の版として閉じ、そのあと AI の版を作る（人の版のきっかけは `interrupted`）。閉じずに書くと `NoMixedRevision` と `NoLostHistory` が破れる。
4. `restoreClosesSessionFirst`: 版を戻す前に、開いているセッションを版として閉じる（きっかけは `interrupted`）。閉じずに戻すと `NoLostHistory` が破れる。
5. `restoreBumpsVersion`: 版を戻したらバージョン番号を上げる。上げないと、ほかのタブの自動保存が戻した内容を上書きし、`NoLostUpdate` が破れる。
   - `restoreChecksVersion`: 確認した下書きと違うときに復元すると、確認後の保存が上書きされ、`NoLostUpdate` が破れる。
6. `publishChecksVersion`: 「公開する」は `If-Match` のバージョン番号を照合し、食い違えば 409 にする（公開ではバージョン番号を上げない）。照合しないと `NoUnseenPublish` が破れる。
7. `onlyEditorWrites`: 自動保存・AI の書き込み・公開・版の復元は、ほかの人のセッションが開いていれば断る（409 `NOTE_BEING_EDITED`）。断らないと、2 人の編集が 1 つの版に混ざり、`NoMixedRevision` が破れる。
8. `takeoverClosesSession`: 引き継ぐときは、相手のセッションを相手の版（`interrupted`）にして閉じてから、同じトランザクションで自分のセッションを開く。閉じずに人だけを入れ替えると、相手の書いた分が版にならないまま公開でき、`PublishedIsRevision` が破れる。
9. `unwrittenSessionLeavesNoRevision`: 引き継いでからまだ書いていないセッションは、版を作らずに閉じる。作ると `NoEmptyRevision` が破れる。
10. `publishChecksTarget`（`publish-target.ts`）: 「公開する」は押した人が確かめた公開先（公開範囲と、比べた公開中の版）も、バージョン番号と同じトランザクションで照合し、食い違えば 409 にする。まだ公開していなくても同じに照合し、初めての公開で選んだ公開範囲は、照合が通ったときだけ公開と同じトランザクションで書く。照合しないと `NoUnconfirmedTarget` が破れる。
11. `visibilityChangeChecksTarget`（`publish-target.ts`）: 公開範囲のダイアログの「変更を反映」（`PUT /notes/{id}/visibility` に `publishedRevision` と `confirmed` を付ける）は、押した人が見ていた公開範囲と公開中の版を、範囲の書き込みと同じトランザクションで照合し、食い違えば 409 にする（`changeVisibility`）。照合しないと、ほかのタブが公開した版の範囲を、見ていないまま変えてしまい、`NoUnconfirmedTarget` が破れる。

`NoUnconfirmedTarget` と 10・11 は、公開範囲を入れると `model.ts` の状態数が上限（200 万）を大きく超えるので、本文・バージョン番号・公開範囲・公開中の版だけを持つ別のモデル（`publish-target.ts`）で確かめている。公開範囲は公開と非公開の 2 つだけで表す。「指定した人だけ」と、指定した人の一覧も、実装では公開範囲と同じ所でまとめて照合する（`targetChanged`）ので、値の種類は増やさない。確かめた、ほかのノートとの関係（`relationIds`）も同じ所で照合し（`relationsReplaced`）、`notes.test.ts` で確かめる。書く画面の 2 つのタブ（自動保存・「公開する」（初めての公開では、選んだ公開範囲も一緒に送る）・閉じて開き直す）と、公開範囲のダイアログでの変更（`PUT /notes/{id}/visibility`。見ていた公開先を照合する）を、すべての順番で動かす。タブが確かめる公開先は、開いたときの値で始め、保存や読み直しでは変えない（`apps/web/lib/autosave.ts` の `target`）。

## この変更が対象か

次のどれかを変えたら、この検査を走らせる。

| ファイル                                           | 対象                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/core/src/domain/revision.ts`             | `sessionCloseReason`、`RevisionTrigger`、`defaultRevisionSettings`（`idleMs`・`maxSessionMs`）                                                                                                                                                                                                                                                                                                        |
| `packages/db/src/schema.ts`                        | `notes` の `version`・`sessionEditorId`・`sessionStartedAt`・`lastEditedAt`・`lastEditedByType`・`publishedRevisionId`、`noteRevisions`、`revisionTriggerEnum`                                                                                                                                                                                                                                        |
| `packages/contract/src/index.ts`                   | `notes.update`・`notes.publish`（`If-Match` のバージョン番号と、本文の `visibility`・`publishedRevision` の照合）、`notes.changeVisibility`（本文の `publishedRevision` の照合）、`notes.takeOver`（編集の引き継ぎで sessionGeneration を照合）、`revisions.restore`（版の復元。If-Match のバージョン番号を照合する）                                                                                 |
| `apps/api/src/notes.ts`                            | `notes.update`・`notes.editDraft`・`notes.publish`・`notes.changeVisibility`・`notes.takeOver` のハンドラー                                                                                                                                                                                                                                                                                           |
| `apps/api/src/revisions.ts`                        | `revisions.restore` のハンドラー                                                                                                                                                                                                                                                                                                                                                                      |
| `packages/core/src/usecases/notes.ts`              | `updateNote`（自動保存と AI の書き込み）と `editDraft`（一部だけの書き換え。どちらも `writeDraft` で書く）、`publishNote`（「公開する」と `targetChanged`）、`changeVisibility`（公開範囲の切り替えと `targetChanged`）、`restoreRevision`（版の復元）、`takeOverEditing`（引き継ぎ）、`denyWrite`（ほかの人が編集中なら断る）、`closeIdleSessions`（区切りのジョブ）。それぞれモデルの同じ名前の遷移 |
| `apps/web/lib/autosave.ts`                         | 書く画面が確かめる公開先（`target`）を変える場面。`publish-target.ts` のタブの公開先と同じ決まり                                                                                                                                                                                                                                                                                                      |
| `packages/adapters/src/notes/postgres.ts`          | `PostgresNoteRepository` の `update`（版の復元も通る）・`publish`・`closeSession`（区切りのジョブと引き継ぎ。notes の行を `FOR NO KEY UPDATE` で押さえ、読み直しから書き込みまでを 1 つのトランザクションで行う）                                                                                                                                                                                     |
| `apps/worker/src/main.ts`                          | `QUEUES.closeIdleSessions` のジョブ（`closeIdleSessions` を呼ぶ）                                                                                                                                                                                                                                                                                                                                     |
| `packages/core/src/verification/revision-session/` | モデル（`model.ts`・`publish-target.ts`）、探索（`../explore.ts`）と照合（`../conform.ts`）、テスト（`model.test.ts`・`publish-target.test.ts`・`../explore.test.ts`）                                                                                                                                                                                                                                |

**同期したコミット: `d17bb19`**（このコミットの上記のコードを、モデルが表していることを確かめた）。`publish-target.ts` は、公開先の照合を入れたプルリクエストのコードに合わせて書いた

このコミット以降に上の対象が変わったかは次で分かる。何か出たら、その差分をモデルと突き合わせる。

```bash
git diff --stat d17bb19 -- packages/core/src/domain/revision.ts packages/db/src/schema.ts packages/contract/src/index.ts apps/api/src/notes.ts apps/api/src/revisions.ts packages/core/src/usecases/notes.ts packages/adapters/src/notes/postgres.ts apps/worker/src/main.ts
```

同期したコミットは、変わったコードをモデルが表していると確かめてから、そのコミットに進める。走らせて通っただけでは進めない。

## 走らせる

```bash
pnpm --filter @knowledge/core exec vitest run src/verification src/usecases/notes.test.ts
```

モデルとユースケースのテストがすべて通れば正常。`pnpm check`（`pnpm test`）にも含まれる。

- 「同じ人の 2 つのタブと AI が…」「持ち主と共同編集者が…」: 正しい決まりのモデルで、上限の範囲で到達できるすべての状態で性質が成り立つか。
- 「〇〇 を守らないと 〇〇 が破れる」（1 人の 7 件と 2 人の 3 件）と「区切りの判定が『編集が止まった』を見落とすと…」: 決まりや判定を壊した版で、検査がちゃんと失敗するか。これが通らなくなったら、検査が何も見なくなっている。
- 「編集セッションの全操作を照合する」（`notes.test.ts`）は、各状態から人と AI の保存、公開、引き継ぎ、版の復元、トークンの書き込みの取り消し、区切りのジョブを実装に渡す。操作とサーバーの前後の状態が同じ場合だけまとめる。結果と保存先に渡す判定を比べる。タブの開閉、読み取り、時間の経過はモデルだけで進める。
  - 時間の上限に届かないよう、すべての順番をたどって照合する遷移を集める所（`beforeAll`）と、操作の種類ごとの照合を分けてある。どちらも、集めた遷移を間引かない。
  - 状態の重複は、項目ごとの値に振った番号の並びで調べる（`explore.ts`）。状態に項目を足すときは、`initial` にも書く（はじめの状態にない項目があると、検査が失敗する）。
  - 復元は人も AI も版 1 を選び、読んだ下書きの番号を If-Match で送る。いまの番号と違えば 409 でノートも履歴も変えない。番号が合うときは次のように照合する。本文番号が下書きと同じなら、モデルでノートと版が変わらず、実装も unchanged で書き込まないことを確かめる。本文番号は書き換えごとの番号なので、異なる番号の本文が実際には同じ文字列になる場合は扱わない。トークンの取り消しは、すべての版を同じトークンが書き、空の下書きに戻す場合を使う。モデルは版ごとの書き手を覚えないため、対象の選び方は別のテストで確かめる。
  - 照合時はモデルのしきい値から区切る理由を独立に求める。実装には無操作と継続の長さをそれぞれ実際のしきい値に合わせた時刻を渡す。
- 「生成した編集セッション」（同じ人のタブと、別の人のタブ）は、fast-check が固定の seed で作った数列を使い、各状態で選べる操作を順にたどる。全探索の時間と書き換え回数の両方を超える手順も含め、各操作を上と同じ方法で照合する。失敗すると、反例を短くした操作の一覧と、再現に使う seed と path が出る。
- 「公開先モデルの各遷移で」（`notes.test.ts`）は、モデルの「公開する」の直前の状態を毎回作り、`publishNote` の結果と保存先に渡す判定を照合する。成功時は公開範囲と本文、版の番号も調べる。画面からの送信、DB への反映、実際に同時に書いたときのロックはこの検査に含まない。
- 「どの順番で動いても、公開した内容は押した人の確かめた公開先にだけ届く」（`publish-target.test.ts`）: 公開先のモデルの到達できる約 5,500 の状態すべてで成り立つか。続く 3 件は、バージョン番号の照合、公開の公開先の照合、公開範囲のダイアログの変更の照合をそれぞれ壊した版で失敗するか。

全探索の上限（`model.ts` の先頭）: タブ 2 つ、AI 1 つ、時計は 4 分まで、本文の書き換えは合計 5 回まで。状態数を抑えるため 10 分・60 分を 2 分・3 分に縮めている（`modelSettings`。「止まった時間 < 最大長」の大小は保つ）。区切りの判定には本物の `sessionCloseReason` を `modelSettings` 付きで呼んでいる。

## 結果の読み方

正しいモデルのテストが落ちると、失敗の説明に、破れた性質の名前と、そこに至るいちばん短い手順が出る（幅優先で探すため）。例:

```
NoLostHistory が破れる:
  tab1 でノートを開く
  tab1 が自動保存する（本文 1、新しいセッション）
  ...
  区切りのジョブが、読んだときの本文 1 で版を作り、セッションを閉じる
```

「本文 N」は N 回目の書き換えでできた本文。手順を 1 行ずつコードに当てはめる。

- **本物のバグ**: どの手順もコードで起こりうる（とくに、1 行が実装でも 1 つのトランザクションになっている）。この場合は性質やモデルを弱めず、手順をコードの言葉で説明して報告する。依頼がなければ製品のコードは直さない。
- **モデルの誤り**: コードでは起こらない手順が入っている（実装では同じトランザクションで済ませている処理をモデルが 2 行に分けている、API にない操作をしている、など）。この場合はモデルをコードに合わせて直し、直した理由をコミットに書く。

本物のコード（たとえば `sessionCloseReason`）を壊すと、正しいモデルのテストに加えて、壊した版のテストも「別の性質が先に破れた」として落ちることがある。まず正しいモデルのテストの手順を読む。

壊した版のテストだけが落ちた（検査が失敗しなくなった）ときは、モデルがその決まりを見なくなっている。性質の検査（`createRevision`・`writeBody`・`invariants`）が外れていないかを見る。

## PostgreSQL で同じノートへの書き込みを重ねる

使い捨ての DB を作成・削除できるテスト用の接続先を `TEST_DATABASE_URL` に指定する。未設定のときはスキップされる。

```bash
pnpm --filter @knowledge/adapters test src/notes/postgres.test.ts -t '編集中の行を'
```

AI が作った版に持ち主が追記した状態から始める。別々の接続で、保存同士、区切り同士、引き継ぎ同士、保存と公開・区切り・引き継ぎ・AI の更新・復元を競合させる。異なる操作はどちらが先に待つ場合も試す。

テスト用の接続で行を押さえ、2 件の書き込みが並んで待つことを `pg_blocking_pids` で確かめてから解放する。両方の応答と DB に残った下書き、セッション、版の履歴、公開中の版を、その順で処理した場合の期待値と比べる。3 件以上の同時実行や別の行を待つ場合はこの検査に含まない。

## 意図して変えるとき

モデルの 1 つの遷移は、実装の 1 つのトランザクションに当たる。ハンドラーやジョブを実装・変更するときは、次を守る。

1. 新しい書き込みの経路を足したら、`next()` に遷移を足す。本文を変えるなら `writeBody`、版を作るなら `createRevision` を通し、性質の検査を迂回しない。
2. 実装が 1 つの処理を複数のトランザクションに分けるなら、モデルの遷移も分ける（壊れた版の `workerSnapshot` が分け方の例）。
3. 決まりを変えるなら、決まりの正本である `Rules` とこのスキルの決まりの一覧、それに実装を、同じプルリクエストで直す。壊した版のテストは残し、新しい決まりにも 1 件足す。
4. 数字（10 分・60 分）を変えても、大小が同じなら `modelSettings` はそのままでよい。`sessionCloseReason` の判定の形を変えたら `SessionsCloseOnTime` の式と突き合わせる。
5. 上限を広げたら実行時間を測り、数秒に収まる範囲にする。

この検証が、確かめないまま入った変更でコードとずれたときは、pstack の `/pstack:maintain-formal-verification-skill` で合わせ直す。

## 範囲外

- 実装されているのはノートの更新（`PATCH /notes/{id}`）、「公開する」（`POST /notes/{id}/publish`）、版の復元（`POST /notes/{id}/revisions/{number}/restore`）、区切りのジョブ。「公開する」の遷移は `publishNote` と `PostgresNoteRepository.publish` に突き合わせた（行をロックしてバージョン番号を照合し、セッションがあれば `publish` の版にして閉じ、最新の版を公開中の版にする。バージョン番号は上げない）。「自動保存」「AI が書く」の遷移は `updateNote` と `PostgresNoteRepository.update` に突き合わせた。「区切りのジョブ」の遷移は `closeIdleSessions` と `PostgresNoteRepository.closeSession` に突き合わせた（行をロックして `sessionCloseReason` で判定し直し、その時点の本文で人の版を作り、バージョン番号を上げずにセッションを閉じる）。「過去の版に戻す」（タブと AI）の遷移は `restoreRevision` と `PostgresNoteRepository.update` に突き合わせた（行をロックしてバージョン番号を照合し、違えば 409 で断る。一致してセッションがあれば `interrupted` の人の版にして閉じ、戻した内容で戻した人の種類の `restore` の版を作り、バージョン番号を上げる。下書きが戻す版と同じなら、ノートと版を変えずに `unchanged` を返す）。「トークンの書き込みをまとめて戻す」の遷移は `revertTokenWrites`（`overwriteDraft`）に突き合わせた（ノートごとに 1 トランザクション。人のセッションが開いているか、最新の版が選んだときと違えば何も書かない。ほかは版の復元と同じ）。画面を離れても区切らないので、「タブを閉じる」の遷移はセッションを開いたままにする。
- 「引き継ぐ」の遷移は `takeOverEditing` と `PostgresNoteRepository.closeSession` に突き合わせた（行をロックし、ほかの人のセッションが開いていれば、書いた分があれば `interrupted` の版にして閉じ、自分のセッションを最終編集なしで開く。下書きの番号は変えず、新しい編集には別の番号を付ける）。書ける人かの判定（`canWrite`）と共同編集者の足し引きは入れていない（`notes.test.ts` で確かめる）。共同編集者の AI と、3 人以上も入れていない。確認した編集の番号が一致する場合だけをこのモデルで扱う。`take-over.oracle.test.ts` は、交代を 0〜2 回挟み、同じ人に戻っても古い番号で引き継げないことと、確認し直せば引き継げることを調べる。
- 1 つのノートだけを見る。版の一覧と取得（読むだけ）、誰にどの版を見せるかは入れていない。ノートをまたぐ処理、ゴミ箱と完全削除は入れていない。公開範囲の変更は `publish-target.ts` だけが入れ、`model.ts` には入れていない。
- `publish-target.ts` は、編集セッション・版の区切り・AI・版の復元を入れていない（どれも公開範囲と公開中の版を変えず、バージョン番号の照合は `model.ts` が確かめる）。MCP の `publish_note` など公開先を送らないクライアントは照合しないので、このモデルの外。
- フィードに流すかとその種類の判定（`feedKindOf`）、文字数の数え方、アウトボックスへのイベント記録は入れていない。
- 画面の入力中でまだ保存していない文字（409 のあと読み直すときに画面で失われうるもの）は見ていない。verify-autosave スキルが確かめる。
- 時計は分単位。1 分の中での細かい時刻の差は、遷移の順番として表している。
