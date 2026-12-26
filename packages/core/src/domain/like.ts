/** ノートかコメントの、いいねの数と、読んでいる人が付けているか */
export interface LikeState {
  count: number;
  liked: boolean;
}

/** だれもいいねを付けていない */
export const NO_LIKES: LikeState = { count: 0, liked: false };
