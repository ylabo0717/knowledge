import type { locale } from '@knowledge/contract';
import type { z } from 'zod';
import type ja from '../messages/ja.json';

/** 文言の名前と差し込む値を、日本語の文言（正本）で型検査する */
declare module 'next-intl' {
  interface AppConfig {
    Locale: z.infer<typeof locale>;
    Messages: typeof ja;
  }
}
