'use client';

import { type ReactNode, useContext, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { labeledRow } from '../../../components/ui/field';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { writtenIn } from '../../../lib/written-in';
import { Failure } from '../../failure-message';
import { ItemName } from '../../settings/item-name';
import { Saving } from './settings-frame';

type Outcome = { succeeded: string } | { failed: string };

/** 設定を実際に試すボタンと、その結果。フォームの中にあれば、保存する前に、書いてある内容で試す */
export function TrySettings<Input>({
  children,
  label,
  help,
  confirm,
  unavailable,
  read,
  run,
}: {
  /** ボタンの中身。試している間かを受け取る */
  children: (pending: boolean) => ReactNode;
  /** ボタンの名前と、試す内容の説明。説明は、書いてある内容で試すときだけ出す */
  label: string;
  help?: string | undefined;
  /** AI エージェントが押すときに、人に確かめる文。書いてあるサーバーにつなぎに行くので、保存しなくても確かめる */
  confirm: string;
  /** API が断るか、API に届かなかったときの文 */
  unavailable: string;
  /** 欄に書いてある内容。形が合わなければ、直し方を返す（試さない）。省くと、いま効いている設定で試す */
  read?: ((form: FormData) => { settings: Input } | { error: string }) | undefined;
  /** 試して、結果の文を返す */
  run: (sending: { settings?: Input }) => Promise<Outcome>;
}) {
  const errorMessage = useApiErrorMessage();
  const [pending, setPending] = useState(false);
  const saving = useContext(Saving);
  const [tried, setTried] = useState<{
    outcome: Outcome;
    written: string;
    last: typeof saving.last;
  } | null>(null);
  // 試したあとに違う内容を保存していれば、保存した設定が失敗しているように読めるので、失敗は出さない。うまくいった結果は、保存のあとにすることも伝えるので残す
  const replaced = tried?.last !== saving.last && tried?.written !== saving.last?.written;
  const outcome = tried && !(replaced && 'failed' in tried.outcome) ? tried.outcome : null;

  async function start(form: HTMLFormElement | null) {
    const written = form ? writtenIn(form) : '';
    const setOutcome = (next: Outcome) => setTried({ outcome: next, written, last: saving.last });
    setTried(null);
    const sending: { settings?: Input } | { error: string } =
      form && read ? read(new FormData(form)) : {};
    if ('error' in sending) {
      setOutcome({ failed: sending.error });
      return;
    }
    setPending(true);
    try {
      setOutcome(await run(sending));
    } catch (error) {
      setOutcome({ failed: errorMessage(error, unavailable) });
    } finally {
      setPending(false);
    }
  }

  return (
    <div className={labeledRow}>
      <div className="grid min-w-0 grid-cols-1 gap-2 sm:col-start-2">
        <ItemName label={label} help={help}>
          <Button
            type="button"
            disabled={pending || saving.pending}
            data-agent-confirm={confirm}
            onClick={(event) => void start(event.currentTarget.closest('form'))}
          >
            {children(pending)}
          </Button>
        </ItemName>
        {outcome && 'succeeded' in outcome && (
          <p role="status" className="wrap-anywhere m-0">
            {outcome.succeeded}
          </p>
        )}
        {outcome && 'failed' in outcome && (
          <Failure className="wrap-anywhere m-0">{outcome.failed}</Failure>
        )}
      </div>
    </div>
  );
}
