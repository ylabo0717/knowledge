import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Places } from './awkward-data.ts';

/** 全ページの巡回のテストに付ける印。先にデータを用意する（playwright.config.ts） */
export const SWEEP_TAG = '@sweep';

// 走らせるたびに Playwright が空にするフォルダー
const file = (name: string) => fileURLToPath(new URL(`../test-results/${name}`, import.meta.url));

/** 管理者のログイン（Cookie） */
export const ADMIN_STATE = file('admin.json');
const PLACES = file('places.json');

export const savePlaces = (places: Places) => writeFileSync(PLACES, JSON.stringify(places));
export const savedPlaces = () => JSON.parse(readFileSync(PLACES, 'utf8')) as Places;
