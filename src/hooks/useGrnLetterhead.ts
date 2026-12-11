import { useEffect, useState } from 'react';
import { collection, db, onSnapshot } from '../supabase';
import {
  DEFAULT_GRN_LETTERHEAD,
  GRN_LETTERHEAD_DOC_ID,
  getGrnLetterhead,
  normalizeGrnLetterhead,
  setCurrentGrnLetterhead,
  subscribeGrnLetterhead,
  type GrnLetterhead,
} from '../utils/grnLetterhead';

/** Live GRN letterhead for the active branch. Falls back to the last cached value. */
export function useGrnLetterhead(): GrnLetterhead {
  const [value, setValue] = useState<GrnLetterhead>(getGrnLetterhead);

  useEffect(() => subscribeGrnLetterhead(setValue), []);

  useEffect(() => {
    const unsub = onSnapshot(
      collection(db, 'settings'),
      snapshot => {
        let found: unknown = null;
        snapshot.forEach(d => {
          if (d.id === GRN_LETTERHEAD_DOC_ID) found = d.data();
        });
        setCurrentGrnLetterhead(found ? normalizeGrnLetterhead(found) : { ...DEFAULT_GRN_LETTERHEAD });
      },
      // Roles that cannot read settings keep the cached letterhead.
      () => {}
    );
    return () => unsub();
  }, []);

  return value;
}
