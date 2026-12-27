// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';
import { SectionSwitch } from './section-switch';

const update = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', () => ({ browserApi: { me: { update } } }));

let root: Root;
let box: HTMLElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // 見たことはタブごとに覚えるので、テストごとに読み込み直す
  vi.resetModules();
  update.mockReset().mockResolvedValue({});
  box = document.body.appendChild(document.createElement('div'));
  root = createRoot(box);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
const show = (content: ReactNode) =>
  act(async () => root.render(<WithMessages>{content}</WithMessages>));

it('閉じると、記録を待たずに消えてフォーカスを上の切り替えに移し、見たことを記録する。記録できなくても消えたままにする', async () => {
  const { WelcomeCard } = await import('./welcome-card');
  update.mockRejectedValue(new TypeError('Failed to fetch'));
  await show(
    <main>
      <SectionSwitch section="notes" />
      <WelcomeCard />
    </main>,
  );
  expect(box.textContent).toContain('はじめての方へ');
  await act(async () =>
    box.querySelector<HTMLElement>('[aria-label="「はじめての方へ」を閉じる"]')?.click(),
  );
  expect(box.textContent).not.toContain('はじめての方へ');
  expect(document.activeElement?.textContent).toBe('ノート');
  expect(update).toHaveBeenCalledExactlyOnceWith(
    { siteGuideSeen: true },
    { context: { keepalive: true } },
  );
});

it('案内を開くと見たことを記録し、隠れて残っているトップからも消える', async () => {
  const { WelcomeCard } = await import('./welcome-card');
  const { SeenRecorder } = await import('./about/seen-recorder');
  await show(<WelcomeCard />);
  await show(
    <>
      <WelcomeCard />
      <SeenRecorder recorded={false} />
    </>,
  );
  expect(box.textContent).not.toContain('はじめての方へ');
  expect(update).toHaveBeenCalledExactlyOnceWith(
    { siteGuideSeen: true },
    { context: { keepalive: true } },
  );
});

it('ほかのタブで見た記録があるときに案内を開くと、送らずに、このタブのトップからも消える', async () => {
  const { WelcomeCard } = await import('./welcome-card');
  const { SeenRecorder } = await import('./about/seen-recorder');
  await show(<WelcomeCard />);
  await show(
    <>
      <WelcomeCard />
      <SeenRecorder recorded />
    </>,
  );
  expect(box.textContent).not.toContain('はじめての方へ');
  expect(update).not.toHaveBeenCalled();
});
