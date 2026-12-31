// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages, wordsIn } from '../../i18n/testing';
import { isReadingOff, READING_KEY, setReadingOff } from '../../lib/reading-marks';
import { DeviceReading } from './device-reading';

const t = wordsIn('DeviceReading');
let root: Root;

/** 端末で前に選んだ設定（off なら記録しない）で画面を開く */
async function open(off: boolean) {
  setReadingOff(localStorage, off);
  await act(async () =>
    root.render(
      <WithMessages>
        <DeviceReading userId="u" />
      </WithMessages>,
    ),
  );
}

const recording = () => document.querySelector<HTMLElement>('[role=switch]');
const shown = () => ({
  on: recording()?.getAttribute('aria-checked'),
  deletable: [t('clearReads'), t('clearFeed')].map((name) =>
    [...document.querySelectorAll('button')].some(
      (button) => button.textContent === name && button.ariaDisabled !== 'true',
    ),
  ),
  message: document.querySelector('[role=status]')?.textContent,
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  root = createRoot(document.body);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('記録している端末でオフにすると、残っている記録を消して、今後は記録しない', async () => {
  await open(false);
  localStorage.setItem(READING_KEY, '{}');
  expect(shown()).toEqual({ on: 'true', deletable: [true, true], message: '' });
  await act(async () => recording()?.click());
  expect(isReadingOff(localStorage)).toBe(true);
  expect(localStorage.getItem(READING_KEY)).toBeNull();
  expect(shown()).toEqual({ on: 'false', deletable: [false, false], message: t('turnedOff') });
});

it('記録しない端末でオンにすると、今後は記録し、記録を消すボタンを押せる', async () => {
  await open(true);
  expect(shown()).toEqual({ on: 'false', deletable: [false, false], message: '' });
  await act(async () => recording()?.click());
  expect(isReadingOff(localStorage)).toBe(false);
  expect(shown()).toEqual({ on: 'true', deletable: [true, true], message: t('turnedOn') });
});
