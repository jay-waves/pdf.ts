import { useEffect, useRef } from 'react';

export function useSettingsAutosave() {
  const timer = useRef<number>(undefined);
  const pending = useRef<(report: boolean) => boolean>(undefined);

  const flush = () => {
    window.clearTimeout(timer.current);
    if (pending.current && !pending.current(true)) return false;
    pending.current = undefined;
    return true;
  };

  useEffect(() => () => {
    window.clearTimeout(timer.current);
    pending.current?.(false);
  }, []);

  return {
    schedule(save: (report: boolean) => boolean, debounce = true) {
      window.clearTimeout(timer.current);
      pending.current = save;
      if (debounce) timer.current = window.setTimeout(flush, 500);
    },
    flush,
    discard() {
      window.clearTimeout(timer.current);
      pending.current = undefined;
    },
  };
}
