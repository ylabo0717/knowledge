import { useSyncExternalStore } from 'react';
import type { SharedToggle, SharedToggles } from './shared-toggles';

/** id のノートの、共有する状態。サーバーで描くときと読み込んだ直後は undefined */
export function useSharedToggle(toggles: SharedToggles, id: string): SharedToggle | undefined {
  return useSyncExternalStore(
    toggles.subscribe,
    () => toggles.get(id),
    () => undefined,
  );
}
