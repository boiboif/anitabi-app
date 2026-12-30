import type { CircleLayer, SymbolLayer } from '@rnmapbox/maps';
import type { ComponentProps } from 'react';

type MapPointLayerFilter = ComponentProps<typeof SymbolLayer>['filter'];
type MapPointCircleStyle = NonNullable<ComponentProps<typeof CircleLayer>['style']>;

export const PLAN_POINT_STROKE_WIDTH = 2.25;

// Both layers draw the same cropped sprite at 116 × 64 logical pixels.
export const POINT_IMAGE_WIDTH = 290;
export const POINT_IMAGE_HEIGHT = 160;
export const POINT_IMAGE_SCALE = 0.4;
// In logical pixels. Regenerate the shared alpha mask after changing the geometry.
export const POINT_IMAGE_RADIUS = 6;
export const POINT_IMAGE_OFFSET_Y = -16;
export const POINT_IMAGE_STYLE = {
  iconImage: ['get', 'iconImage'],
  iconSize: POINT_IMAGE_SCALE,
  iconAllowOverlap: true,
  iconIgnorePlacement: true,
  iconAnchor: 'bottom',
  iconOffset: [0, POINT_IMAGE_OFFSET_Y],
} satisfies NonNullable<ComponentProps<typeof SymbolLayer>['style']>;

export function getPointImageId(fileUri: string) {
  // Use the versioned cache filename so a late native load cannot replace a newer photo.
  return `point_img_${fileUri.slice(fileUri.lastIndexOf('/') + 1)}`;
}

/** Exclude the selected feature from both native rendering and source hit testing. */
export function getUnselectedMapPointFilter(
  filter: MapPointLayerFilter,
  bangumiId?: number,
  pointId?: string,
): MapPointLayerFilter {
  if (bangumiId === undefined || pointId === undefined) return filter;
  const unselected = ['any', ['!=', ['get', 'bangumiId'], bangumiId], ['!=', ['get', 'id'], pointId]] as const;
  return filter ? ['all', filter, unselected] : unselected;
}

/** Shared native zoom expressions keep the selected overlay exactly aligned with its underlying dot. */
export function getMapPointCircleStyle(maxVisualDiameter?: number): MapPointCircleStyle {
  // The plan supplies an explicit diameter cap. Mapbox draws the stroke outside
  // the fill, so split the same 11px outer radius at zoom 18 between the two.
  const stroke = maxVisualDiameter === undefined ? 3 : PLAN_POINT_STROKE_WIDTH;
  const radius = 11 - stroke;
  const maxScale = Math.min(2, (maxVisualDiameter ?? 24) / 22);
  // End the home interpolation where the original curve reaches 24px, then hold its size.
  // Moving only the final value at zoom 22 would also slow growth before reaching the cap.
  // Explicit caps preserve the plan map's existing curve.
  const maxSizeZoom =
    maxVisualDiameter === undefined
      ? 18 + Math.log(1 + (maxScale - 1) * (1.75 ** (22 - 18) - 1)) / Math.log(1.75)
      : 22;
  const sizeAtZoom = (size: number): MapPointCircleStyle['circleRadius'] => [
    'interpolate',
    ['exponential', 1.75],
    ['zoom'],
    12,
    size * Math.min(0.5, maxScale),
    18,
    size * Math.min(1, maxScale),
    maxSizeZoom,
    size * maxScale,
  ];
  return {
    circleSortKey: 90_001,
    circleColor: ['get', 'color'],
    circleRadius: sizeAtZoom(radius),
    circleStrokeWidth: sizeAtZoom(stroke),
    circleStrokeColor: '#ffffff',
  };
}
