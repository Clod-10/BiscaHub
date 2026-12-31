import allBeersUrl from '../assets/avatars/all_beers.webp';
import biscahubLogoUrl from '../assets/avatars/biscahub_logo.webp';
import cottonParrotUrl from '../assets/avatars/cotton_parrot.webp';
import gattoBarileUrl from '../assets/avatars/gatto_barile.webp';
import jackMonkeyUrl from '../assets/avatars/jack_monkey.webp';
import krakenUrl from '../assets/avatars/kraken.webp';
import pieroPigeonUrl from '../assets/avatars/piero_pigeon.webp';
import whiteCrabUrl from '../assets/avatars/white_crab.webp';
import type { AvatarId } from '../services/accountProtocol';

export interface AvatarOption {
  id: AvatarId;
  label: string;
  imageUrl: string;
}

export const AVATAR_CATALOG: readonly AvatarOption[] = [
  { id: 'kraken', label: 'Kraken', imageUrl: krakenUrl },
  { id: 'cotton_parrot', label: 'Pappagallo di Cotton', imageUrl: cottonParrotUrl },
  { id: 'piero_pigeon', label: 'Piccione di Piero', imageUrl: pieroPigeonUrl },
  { id: 'gatto_barile', label: 'Gatto Barile', imageUrl: gattoBarileUrl },
  { id: 'biscahub_logo', label: 'BiscaHub', imageUrl: biscahubLogoUrl },
  { id: 'jack_monkey', label: 'Scimmia Jack', imageUrl: jackMonkeyUrl },
  { id: 'white_crab', label: 'Granchio Bianco', imageUrl: whiteCrabUrl },
  { id: 'all_beers', label: 'All Beers', imageUrl: allBeersUrl },
];

const AVATAR_BY_ID: Readonly<Record<AvatarId, AvatarOption>> = Object.fromEntries(
  AVATAR_CATALOG.map((opt) => [opt.id, opt])
) as Record<AvatarId, AvatarOption>;

export function getAvatarOption(id: AvatarId | null | undefined): AvatarOption | null {
  if (!id) return null;
  return AVATAR_BY_ID[id] ?? null;
}
