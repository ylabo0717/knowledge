import type { ReactNode } from 'react';
import { ClientMessages } from '../../i18n/client-messages';

/** 編集画面（note-editor.tsx）が使う文言を渡す。編集画面を出すページで、編集画面を包む */
export function EditorMessages({ children }: { children: ReactNode }) {
  return (
    <ClientMessages
      names={[
        'BodyCards',
        'BodyEditor',
        'BodyWords',
        'CoEditors',
        'Visibility',
        'Comments',
        'CommentsSetting',
        'Connections',
        'CopyButton',
        'CopyLink',
        'Decided',
        'Editor',
        'EmojiPicker',
        'Figure',
        'LeftDraft',
        'NoteFinder',
        'OutdatedButton',
        'PeoplePicker',
        'PickNote',
        'Publish',
        'SecretWarning',
        'Readers',
        'Relations',
        'Review',
        'Suggestions',
        'TagInput',
        'TextChange',
        'TrashButton',
        'UnavailableFiles',
      ]}
    >
      {children}
    </ClientMessages>
  );
}
