import { useEffect, useState } from 'react';
import {
  CARD_BACK_CHANGED_EVENT,
  CARD_BACK_STORAGE_KEY,
  getSavedCardBack,
  type CardBackId,
} from '../utils/cardBacks';

export function useSelectedCardBack(): CardBackId {
  const [cardBackId, setCardBackId] = useState<CardBackId>(() => getSavedCardBack());

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sync = () => setCardBackId(getSavedCardBack());
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === CARD_BACK_STORAGE_KEY) {
        sync();
      }
    };
    window.addEventListener(CARD_BACK_CHANGED_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(CARD_BACK_CHANGED_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return cardBackId;
}
