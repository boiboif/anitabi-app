import type { MapPointReference } from '@/store/use-map-browse';
import { getUnselectedMapPointFilter } from '@/utils/map-point-style';
import { CircleLayer } from '@rnmapbox/maps';
import { createContext, useContext, useMemo, type ComponentProps } from 'react';

type MarkerFilter = ComponentProps<typeof CircleLayer>['filter'];

// Only the ordinary dot needs to be excluded. Photos keep their original placement.
export const MapMarkerSelectionContext = createContext<MapPointReference | 'hidden' | null>(null);
const HIDDEN_FILTER: MarkerFilter = ['literal', false];

export function SelectableCircleLayer({ filter, ...props }: ComponentProps<typeof CircleLayer>) {
  const selected = useContext(MapMarkerSelectionContext);
  const bangumiId = selected === 'hidden' ? undefined : selected?.bangumiId;
  const pointId = selected === 'hidden' ? undefined : selected?.pointId;
  // Keep the native layer filter stable across camera-driven renders.
  const unselected = useMemo(
    () => getUnselectedMapPointFilter(filter, bangumiId, pointId),
    [filter, bangumiId, pointId],
  );
  return <CircleLayer {...props} filter={selected === 'hidden' ? HIDDEN_FILTER : unselected} />;
}
