import { otherUser } from '@knowledge/contract';
import { ORPCError } from '@orpc/client';

/** 書いた人と、いまログインしている人が違うので断られたこと（どの API でも起こる。契約の WRITER_HEADER） */
export const isOtherUser = (error: unknown): boolean =>
  error instanceof ORPCError && error.code === otherUser.code;
