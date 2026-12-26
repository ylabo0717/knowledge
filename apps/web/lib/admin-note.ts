/** 入力（ノートの URL か ID）からノートの ID を取り出す。見つからなければ null */
export function noteIdOf(input: string): string | null {
  return (
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
      .exec(input)?.[0]
      .toLowerCase() ?? null
  );
}
