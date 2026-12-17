import {useSyncExternalStore} from 'react';
import {onMapChange,readMapPalette} from './map-palette';

export function useMapPalette(){
  return useSyncExternalStore(onMapChange,readMapPalette);
}
