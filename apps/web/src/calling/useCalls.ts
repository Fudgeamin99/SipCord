import { useSyncExternalStore } from 'react';
import type { CallController } from './controller';

export function useCalls(c: CallController) {
  return useSyncExternalStore(c.subscribe, c.getSnapshot);
}
