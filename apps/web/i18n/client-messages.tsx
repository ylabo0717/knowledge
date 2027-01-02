import type { Messages } from 'next-intl';
import { getMessages, getTimeZone } from 'next-intl/server';
import type { ReactNode } from 'react';
import { AddedMessages } from './added-messages';

/**
 * ブラウザーで動く部品に、使う文言だけを渡す。渡した文言は画面の HTML に入るので、children の中の部品が使う名前だけを書く。
 * どの画面でも使う文言は app/layout.tsx が渡し、画面ごとの文言はその画面が足す（渡し忘れは client-messages.test.ts が見つける）
 */
export async function ClientMessages({
  names,
  children,
}: {
  names: readonly (keyof Messages)[];
  children: ReactNode;
}) {
  const [messages, timeZone] = await Promise.all([getMessages(), getTimeZone()]);
  return (
    <AddedMessages
      messages={Object.fromEntries(names.map((name) => [name, messages[name]]))}
      timeZone={timeZone}
    >
      {children}
    </AddedMessages>
  );
}
