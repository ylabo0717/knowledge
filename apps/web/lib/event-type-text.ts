import type { Words } from '../i18n/words';
import type { FailedDelivery } from './api';

/** イベントの種類の、文言（Deliveries の type）での名前。文言の名前に「.」は使えない */
const EVENT_TYPES = {
  'note.revision_created': 'revisionCreated',
  'note.published': 'published',
  'note.visibility_changed': 'visibilityChanged',
  'note.status_changed': 'statusChanged',
  'note.first_shared': 'firstShared',
  'note.owner_changed': 'ownerChanged',
  'note.trashed': 'trashed',
  'note.restored': 'restored',
  'note.purged': 'purged',
  'note.liked': 'liked',
  'comment.posted': 'commentPosted',
  'comment.edited': 'commentEdited',
  'comment.deleted': 'commentDeleted',
  'comment.liked': 'commentLiked',
  'suggestion.changed': 'suggestionChanged',
  'peer_review.requested': 'peerReviewRequested',
  'peer_review.confirmed': 'peerReviewConfirmed',
  'attachment.content_read': 'contentRead',
  'attachment.deleted': 'attachmentDeleted',
} as const satisfies Record<FailedDelivery['type'], string>;

/** 配信に失敗したイベントの種類の名前 */
export const eventTypeText = (type: FailedDelivery['type'], t: Words<'Deliveries'>) =>
  t(`type.${EVENT_TYPES[type]}`);
