import { useSyncExternalStore } from 'react';
import {
  CARD_BACK_CHANGED_EVENT,
  CARD_BACK_STORAGE_KEY,
  getSavedCardBack,
  type CardBackId,
} from '../utils/cardBacks';

// Single shared module-level store prevents mounting 100+ duplicate window event listeners across card backs
const listeners = new Set<() => void>();
let currentCardBack: CardBackId = getSavedCardBack();
let windowHooked = false;

function refreshSnapshot(): void {
  const next = getSavedCardBack();
  if (next !== currentCardBack) {
    currentCardBack = next;
  }
  for (const listener of listeners) {
    listener();
  }
}

function handleStorage(e: StorageEvent): void {
  if (!e.key || e.key === CARD_BACK_STORAGE_KEY) {
    refreshSnapshot();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!windowHooked && typeof window !== 'undefined') {
    windowHooked = true;
    window.addEventListener(CARD_BACK_CHANGED_EVENT, refreshSnapshot);
    window.addEventListener('storage', handleStorage);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && windowHooked && typeof window !== 'undefined') {
      windowHooked = false;
      window.removeEventListener(CARD_BACK_CHANGED_EVENT, refreshSnapshot);
      window.removeEventListener('storage', handleStorage);
    }
  };
}

function getSnapshot(): CardBackId {
  return currentCardBack;
}

function getServerSnapshot(): CardBackId {
  return 'biscahub';
}

export function useSelectedCardBack(): CardBackId {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
