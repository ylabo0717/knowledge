import type { Note } from '../../../lib/api';
import { FreshOnOpen } from '../../fresh-on-open';
import { OutdatedMessage } from './outdated-message';
import { SuccessorPicker } from './successor-picker';

/** 読む画面では持ち主だけが、古い情報の注意から後継を選べる。 */
export function OutdatedNotice({
  id,
  successor,
  manages,
}: {
  id: string;
  successor: Note['successor'];
  manages: boolean;
}) {
  return (
    <OutdatedMessage successor={successor}>
      {manages && (
        <FreshOnOpen>
          <SuccessorPicker id={id} successorId={successor?.id ?? null} />
        </FreshOnOpen>
      )}
    </OutdatedMessage>
  );
}
