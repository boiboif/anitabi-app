import { getMapThumbnailSnapshot, requestMapThumbnails, subscribeMapThumbnails } from '@/lib/map-thumbnails';
import { useDeepCompareEffect } from 'ahooks';
import { useIsFocused } from 'expo-router';
import { useSyncExternalStore } from 'react';

export function useMapThumbnails(visible: readonly { imageUrl: string }[], selected?: string, paused = false) {
  const focused = useIsFocused();
  // Camera events can produce a new candidate array every frame. Compare only
  // the image URLs (in stable point order), never full point or work objects.
  const urls = visible.map((item) => item.imageUrl);
  const suspended = paused || !focused;
  useDeepCompareEffect(() => requestMapThumbnails(new Set(urls), selected, suspended), [urls, selected, suspended]);
  return useSyncExternalStore(subscribeMapThumbnails, getMapThumbnailSnapshot);
}

// The selection uses the same snapshot as the registry, without subscribing
// to changes to every ordinary image on the map.
export function useSelectedMapThumbnail(url?: string) {
  return useSyncExternalStore(subscribeMapThumbnails, () => url ? getMapThumbnailSnapshot().get(url) : undefined);
}
