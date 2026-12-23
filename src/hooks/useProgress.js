import { useCallback, useEffect, useState } from 'react';
import { loadProgress, syncProgress, peekProgress } from '../lib/learn.js';
import { useEngine } from '../lib/engine.js';

/** Your places, cards and saved lines; read again when you come back from a lesson. */
export function useProgress() {
  const engine = useEngine();
  const [prog, setProg] = useState(peekProgress);
  const again = useCallback(() => { syncProgress().then(setProg).catch(() => {}); }, []);
  useEffect(() => { loadProgress().then(p => setProg(o => o || p)); again(); }, [again, engine.online]);
  useEffect(() => { const f = () => { if (!document.hidden) again(); }; document.addEventListener('visibilitychange', f); window.addEventListener('pageshow', f);
    return () => { document.removeEventListener('visibilitychange', f); window.removeEventListener('pageshow', f); }; }, [again]);
  return [prog, again];
}
