import type { PreviewRoute } from '@/hooks/use-walking-preview';
import type { CameraStop } from '@rnmapbox/maps';

type Viewport = { width: number; height: number; top: number; bottom: number; left: number; right: number };

function mercatorY(latitude: number) {
  return Math.asinh(Math.tan((Math.max(-85.051129, Math.min(85.051129, latitude)) * Math.PI) / 180)) / (2 * Math.PI);
}

/**
 * Fit a north-up, flat route with explicit padding. Native bounds fitting can
 * add the previous card's insets a second time when switching between steps.
 */
export function getWalkingCamera(preview: PreviewRoute, viewport: Viewport): CameraStop {
  const { route, origin, destination, stepIndex } = preview;
  const step = stepIndex === null ? null : route.steps[stepIndex];
  const points = step?.coordinates ?? route.coordinates;
  let west = Infinity,
    east = -Infinity,
    south = Infinity,
    north = -Infinity;
  const reference = points[0][0];
  function include([lng, lat]: [number, number]) {
    const x = lng + 360 * Math.round((reference - lng) / 360);
    west = Math.min(west, x);
    east = Math.max(east, x);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  for (const point of points) include(point);
  // Directions may snap to the road outside the actual pilgrimage spot.
  if (!step || step.type === 'depart') include(origin);
  if (!step || step.type === 'arrive') include(destination);

  const { width, height, top, bottom, left, right } = viewport;
  const availableHeight = Math.max(1, height - top - bottom);
  // Leave room for the destination flag and the full width of its centered label.
  const sideMargin = Math.min(!step || step.type === 'arrive' ? 76 : 48, (width - left - right) * 0.25);
  const padding = {
    paddingLeft: left + sideMargin,
    paddingRight: right + sideMargin,
    paddingTop: top + Math.min(108, availableHeight * 0.35),
    // Bottom already includes the overview button. The origin label extends
    // 35 px below its anchor, even with the step list expanded.
    paddingBottom: bottom + Math.min(56, availableHeight * 0.35),
  };
  const w = Math.max(1, width - padding.paddingLeft - padding.paddingRight);
  const h = Math.max(1, height - padding.paddingTop - padding.paddingBottom);
  const y1 = mercatorY(south);
  const y2 = mercatorY(north);
  const scale = Math.min((w * 360) / (east - west), h / (y2 - y1));
  return {
    centerCoordinate: [
      (((west + east) / 2 + 540) % 360) - 180,
      (Math.atan(Math.sinh((y1 + y2) * Math.PI)) * 180) / Math.PI,
    ],
    zoomLevel: Math.max(0, Math.min(18, Math.log2(scale / 512))),
    heading: 0,
    pitch: 0,
    padding,
    animationDuration: 450,
    animationMode: 'easeTo',
  };
}
