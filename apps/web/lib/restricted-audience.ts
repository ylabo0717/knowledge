import type { NoteDraft } from './api';
import { type Audience, applyAudience, type ChosenPeople } from './audience';

type Person = NoteDraft['readers'][number];
type Recipient = { person: Person; role: 'reader' | 'coEditor' | 'both' };

export function restrictedAudience(readers: Person[], coEditors: Person[]): Recipient[] {
  const people = new Map<string, Recipient>();
  for (const person of readers) {
    if (!person.disabled) people.set(person.id, { person, role: 'reader' });
  }
  for (const person of coEditors) {
    if (!person.disabled) {
      people.set(person.id, { person, role: people.has(person.id) ? 'both' : 'coEditor' });
    }
  }
  return [...people.values()];
}

export function publicationAudience({
  visibility,
  readers,
  coEditors,
}: Pick<NoteDraft, 'visibility' | 'readers' | 'coEditors'>) {
  const people = visibility === 'restricted' ? restrictedAudience(readers, coEditors) : [];
  const audience = visibility === 'restricted' && people.length === 0 ? 'unshared' : visibility;
  const closed = audience === 'private' || audience === 'unshared' ? 'yes' : 'no';
  return { audience, people, closed } as const;
}

/** 送信した公開先で、結果を確認中の案内も「確定」と「公開」に分ける */
export function publicationStatus(target: ChosenPeople, audience: Audience) {
  return { closed: publicationAudience(applyAudience(target, audience)).closed };
}

export function hasTrashAudience(
  publishedRevision: NoteDraft['publishedRevision'],
  coEditors: NoteDraft['coEditors'],
) {
  return publishedRevision !== null || coEditors.some((person) => !person.disabled);
}
