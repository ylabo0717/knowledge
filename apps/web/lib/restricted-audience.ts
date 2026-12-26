import type { NoteDraft } from './api';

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
