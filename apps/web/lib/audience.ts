import type { NoteDraft } from './api';

/** 公開範囲と、「指定した人だけ」の読める人（ほかの公開範囲なら空）。書く画面の公開の確認と、公開範囲のダイアログで選ぶ */
export type Audience = Pick<NoteDraft, 'visibility' | 'readers'>;
/** 持ち主が選んだ人。readers は「指定した人だけ」の読める人（ほかの公開範囲なら空）、coEditors は共同編集者（非公開なら空） */
export type ChosenPeople = Pick<NoteDraft, 'readers' | 'coEditors'>;
type Person = NoteDraft['readers'][number];

/** 人の一覧を、API に送るユーザー名の一覧にする */
export const handlesOf = (people: readonly Person[]): string[] =>
  people.map(({ handle }) => handle);

/** 同じ人たちかを比べる値。送り先と同じくユーザー名で比べる（表示名やアイコンが変わっても同じ人）。並びは問わない */
export const peopleKey = (people: readonly Person[]): string => handlesOf(people).toSorted().join();

export const sameAudience = (a: Audience, b: Audience): boolean =>
  a.visibility === b.visibility && peopleKey(a.readers) === peopleKey(b.readers);

/**
 * 画面で選んでいる途中の公開範囲と読める人を、確定したときに反映されるものにする。選んでいる途中は、ほかの公開範囲へ移っても
 * 読める人を覚えておく（矢印キーで通り過ぎて戻ったときに、選び直させない）
 */
export const settledAudience = ({ visibility, readers }: Audience): Audience => ({
  visibility,
  readers: visibility === 'restricted' ? readers : [],
});

/**
 * from の公開範囲と読める人を to に替えたあとの相手。非公開にすると、共同編集者も外れる。
 * 決まりの正本は中核の nextAccess（packages/core/src/usecases/notes.ts）で、確定する前にだれが外れるかを見せるためにここでも求める
 */
export const applyAudience = <T extends ChosenPeople>(from: T, to: Audience): T & Audience => ({
  ...from,
  ...settledAudience(to),
  coEditors: to.visibility === 'private' ? [] : from.coEditors,
});

/** 読める人の一覧に person を足すか（chosen が true）外す */
export const withPerson = (
  people: readonly Person[],
  person: Person,
  chosen: boolean,
): Person[] => [
  ...people.filter(({ handle }) => handle !== person.handle),
  ...(chosen ? [person] : []),
];

const without = (people: readonly Person[], excluded: readonly Person[]) =>
  people.filter(({ handle }) => !excluded.some((person) => person.handle === handle));

/**
 * from を to に変えると、読めなくなる人（readers）と、共同編集者でなくなる人（coEditors）。非公開にすると共同編集者は全員外れる。
 * 共同編集者のまま残る人は、読める人から外れても読めるので入れない。全員が読めるようになるなら、読めなくなる人はいない。
 * 全員に公開していたノートを読めなくなる人は、数えられないので入らない（公開範囲の文で伝える）
 */
export function lostPeople(from: Audience & ChosenPeople, to: Audience): ChosenPeople {
  if (to.visibility === 'public') return { readers: [], coEditors: [] };
  const after = applyAudience(from, to);
  return {
    readers: without(from.readers, [...after.readers, ...from.coEditors]),
    coEditors: without(from.coEditors, after.coEditors),
  };
}

/** from を to に変えると、新しく読めるようになる人。全員に公開するなら everyone（人数は数えられない）。広がらなければ null */
export function gainedReaders(
  from: Audience & ChosenPeople,
  to: Audience,
): 'everyone' | Person[] | null {
  if (from.visibility === 'public') return null;
  if (to.visibility === 'public') return 'everyone';
  const gained = without(settledAudience(to).readers, [...from.readers, ...from.coEditors]);
  return gained.length === 0 ? null : gained;
}

/** 本文で呼んだ人（mentions）のうち、audience では読めない人。「指定した人だけ」のときだけ調べる（全員に公開すれば全員が読め、非公開ならだれにも見せないと分かって選んでいる） */
export const unreadableMentions = (
  mentions: readonly Person[],
  { visibility, readers, coEditors }: Audience & ChosenPeople,
): Person[] => (visibility === 'restricted' ? without(mentions, [...readers, ...coEditors]) : []);
