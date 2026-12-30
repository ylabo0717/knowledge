import { type AutosaveState, type WaitingAttachments, waitingToSave } from './autosave';

export function askDailyDate(
  opened: string,
  today: string,
  continued: string,
  state: AutosaveState,
  composing: boolean,
  attachments: WaitingAttachments,
) {
  return (
    today !== '' &&
    today !== opened &&
    today !== continued &&
    state.note.id === null &&
    state.note.inDoubt === null &&
    state.status.kind === 'idle' &&
    !waitingToSave(state) &&
    !composing &&
    attachments.uploading === 0 &&
    attachments.failed === 0
  );
}
