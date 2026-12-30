import type { PreviewRoute } from '@/hooks/use-walking-preview';
import type { MapCoordinate } from './map-viewport';
import type { CameraStop } from '@rnmapbox/maps';

export const WALKING_HALO_RADIUS = 18;

type Viewport = { width: number; height: number; top: number; bottom: number; left: number; right: number };
export type WalkingCamera = CameraStop & {
  centerCoordinate: MapCoordinate;
  heading: number;
  zoomLevel: number;
  padding: Required<NonNullable<CameraStop['padding']>>;
};

/** Keep the walker below the center of the usable map so there is space ahead. */
export function getWalkingFollowCamera(
  position: MapCoordinate,
  bearing: number,
  viewport: Viewport,
  arrived = false,
): WalkingCamera {
  const { top, bottom, left, right, height } = viewport;
  const room = Math.max(0, height - top - bottom);
  return {
    centerCoordinate: position,
    zoomLevel: 18,
    heading: arrived ? 0 : bearing,
    pitch: 0,
    padding: {
      paddingTop: top + (arrived ? Math.min(48, room * 0.25) : room * 0.32),
      paddingBottom: bottom,
      paddingLeft: left,
      paddingRight: right,
    },
    animationMode: 'easeTo',
    animationDuration: 600,
  };
}

function mercatorY(latitude: number) {
  return Math.asinh(Math.tan((Math.max(-85.051129, Math.min(85.051129, latitude)) * Math.PI) / 180)) / (2 * Math.PI);
}

// All walking cameras are flat. Project the real fix into the last padded
// follow view so a reroute can hold still unless the blue dot would disappear.
export function isWalkingPositionVisible(camera: WalkingCamera, point: MapCoordinate, viewport: Viewport) {
  const { centerCoordinate, heading, zoomLevel, padding } = camera;
  const scale = 512 * 2 ** zoomLevel;
  const dx = ((((point[0] - centerCoordinate[0] + 540) % 360) - 180) / 360) * scale;
  const dy = (mercatorY(centerCoordinate[1]) - mercatorY(point[1])) * scale;
  const angle = (heading * Math.PI) / 180;
  const { width, height, top, bottom, left, right } = viewport;
  const x = (width + padding.paddingLeft - padding.paddingRight) / 2 + dx * Math.cos(angle) + dy * Math.sin(angle);
  const y = (height + padding.paddingTop - padding.paddingBottom) / 2 - dx * Math.sin(angle) + dy * Math.cos(angle);
  const radius = WALKING_HALO_RADIUS;
  return x >= left + radius && x <= width - right - radius && y >= top + radius && y <= height - bottom - radius;
}

export function getWalkingStartCamera(position: MapCoordinate, start: MapCoordinate, viewport: Viewport) {
  return fitWalkingBounds([position, start], viewport);
}

export function getWalkingCamera(preview: PreviewRoute, viewport: Viewport): CameraStop {
  const { route, origin, destination, stepIndex } = preview;
  const step = stepIndex === null ? null : route.steps[stepIndex];
  return fitWalkingBounds(
    step?.coordinates ?? route.coordinates,
    viewport,
    !step || step.type === 'depart' ? origin : undefined,
    !step || step.type === 'arrive' ? destination : undefined,
  );
}

/**
 * Fit a north-up, flat route with explicit padding. Native bounds fitting can
 * add the previous card's insets a second time when switching between steps.
 */
function fitWalkingBounds(
  points: MapCoordinate[],
  viewport: Viewport,
  origin?: MapCoordinate,
  destination?: MapCoordinate,
): WalkingCamera {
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
  if (origin) include(origin);
  if (destination) include(destination);

  const { width, height, top, bottom, left, right } = viewport;
  const availableHeight = Math.max(1, height - top - bottom);
  // Leave room for the destination flag and the full width of its centered label.
  const sideMargin = Math.min(destination ? 76 : 48, (width - left - right) * 0.25);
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
