import type { WalkingRoute } from '@/services/walking-directions';
import type { MapCoordinate } from '@/utils/map-viewport';

export type WalkingFix = {
  coordinate: MapCoordinate;
  timestamp: number;
  accuracy: number;
  stationary?: boolean;
  heading?: number;
};

export type WalkingProgress = {
  coordinate: MapCoordinate;
  bearing: number;
  segmentIndex: number;
  nextStepIndex: number;
  distanceToStep: number;
  fraction: number;
  remainingDistance: number;
  remainingDuration: number;
  approachingDestination: boolean;
  weakAtDestination: boolean;
  arrived: boolean;
  uncertain: boolean;
  offRoute: boolean;
  // Only the previous match and pending confirmations are needed. No position history.
  offset: number;
  timestamp?: number;
  pendingOffset?: number;
  pendingTurn?: number;
  nearDestination?: boolean;
  offSince?: number;
  offCount?: number;
};

const JOIN_ROUTE_METERS = 15;
const ARRIVAL_METERS = 15;
const MAX_GAP_MS = 15_000;
const METERS_PER_DEGREE = 111_195;
const wrap = (degrees: number) => ((degrees + 540) % 360) - 180;
const clamp = (value: number) => Math.min(1, Math.max(0, value));
const bearing = (dx: number, dy: number) => ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;

// Routes are capped at 10 km. Use a local metric plane to project onto segments,
// keeping geometric lengths separate from Directions' distances and durations.
function measure(route: WalkingRoute) {
  const [lon, lat] = route.coordinates[0];
  const scaleX = METERS_PER_DEGREE * Math.cos((lat * Math.PI) / 180);
  const project = ([x, y]: MapCoordinate) => ({
    x: wrap(x - lon) * scaleX,
    y: (y - lat) * METERS_PER_DEGREE,
  });
  function distance(a: MapCoordinate, b: MapCoordinate) {
    return Math.hypot(wrap(b[0] - a[0]) * scaleX, (b[1] - a[1]) * METERS_PER_DEGREE);
  }
  let length = 0;
  const segments = route.coordinates.slice(1).map((end, index) => {
    const start = route.coordinates[index];
    const { x, y } = project(start);
    const dx = wrap(end[0] - start[0]) * scaleX;
    const dy = (end[1] - start[1]) * METERS_PER_DEGREE;
    const size = Math.hypot(dx, dy);
    const segment = { x, y, dx, dy, size, offset: length };
    length += size;
    return segment;
  });
  let stepLength = 0;
  const stepEnds = route.steps.map(({ coordinates }) => {
    for (let i = 1; i < coordinates.length; i++) stepLength += distance(coordinates[i - 1], coordinates[i]);
    return stepLength;
  });
  return { project, distance, segments, length, stepEnds, stepLength };
}

const measurements = new WeakMap<WalkingRoute, ReturnType<typeof measure>>();

function geometryFor(route: WalkingRoute) {
  let geometry = measurements.get(route);
  if (!geometry) {
    geometry = measure(route);
    measurements.set(route, geometry);
  }
  return geometry;
}

function projectFix(segment: ReturnType<typeof measure>['segments'][number], x: number, y: number) {
  const { dx, dy, size } = segment;
  const u = x - segment.x;
  const v = y - segment.y;
  const t = size ? clamp((u * dx + v * dy) / (size * size)) : 0;
  return { along: segment.offset + t * size, separation: Math.hypot(u - t * dx, v - t * dy) };
}

/** Only before joining a new route. A walker can reach the road beyond its first vertex. */
export function distanceToWalkingStart(route: WalkingRoute, origin: MapCoordinate, fix: WalkingFix) {
  const start = route.coordinates[0];
  const geometry = geometryFor(route);
  // A later departure from an on-road origin is a deviation, not a snapped start.
  if (geometry.distance(origin, start) <= JOIN_ROUTE_METERS) return;
  const { x, y } = geometry.project(fix.coordinate);
  if (geometry.segments.some((segment) => projectFix(segment, x, y).separation <= JOIN_ROUTE_METERS)) return;
  return geometry.distance(fix.coordinate, start);
}

function closestMatch(geometry: ReturnType<typeof measure>, fix: WalkingFix, last: number, reach?: number) {
  const { x, y } = geometry.project(fix.coordinate);
  const margin = Math.max(6, fix.accuracy / 2);
  let offset = 0;
  let gap = Infinity;
  let best = Infinity;
  let local = false;
  for (const segment of geometry.segments) {
    const { along, separation } = projectFix(segment, x, y);
    // Parallel streets can both fall inside the GPS error circle. Prefer a
    // reachable segment even when repeated drift puts the fix on the return leg.
    const deviation = Math.abs(along - last);
    const reachable = reach !== undefined && deviation <= reach && separation <= fix.accuracy;
    if (local && !reachable) continue;
    const score = separation + Math.min(deviation * 0.25, margin);
    if ((!local && reachable) || score < best || (score === best && deviation < Math.abs(offset - last))) {
      local = reachable;
      best = score;
      gap = separation;
      offset = along;
    }
  }
  return { offset, gap };
}

function stepProgress(route: WalkingRoute, geometry: ReturnType<typeof measure>, fraction: number) {
  // Directions describes the action at the start of each step. Retain the
  // immediate turn at the junction until the walker starts the next leg.
  const { stepEnds, stepLength } = geometry;
  const position = fraction * stepLength;
  let i = 0;
  let remainingDistance = route.distance;
  let remainingDuration = route.duration;
  while (i + 1 < stepEnds.length && stepEnds[i] <= position) {
    remainingDistance -= route.steps[i].distance;
    remainingDuration -= route.steps[i].duration;
    i++;
  }
  const start = stepEnds[i - 1] ?? 0;
  const done = stepEnds[i] > start ? clamp((position - start) / (stepEnds[i] - start)) : 1;
  const atTurn = i > 0 && position - start < 2 && route.steps[i].type !== 'arrive';
  return {
    nextStepIndex: atTurn ? i : Math.min(i + 1, route.steps.length - 1),
    distanceToStep: atTurn ? 0 : route.steps[i].distance * (1 - done),
    remainingDistance: Math.max(0, remainingDistance - route.steps[i].distance * done),
    remainingDuration: Math.max(0, remainingDuration - route.steps[i].duration * done),
  };
}

export function resetWalkingContinuity(previous?: WalkingProgress): WalkingProgress | undefined {
  if (!previous) return;
  return {
    ...previous,
    timestamp: undefined,
    pendingOffset: undefined,
    pendingTurn: undefined,
    nearDestination: false,
    weakAtDestination: false,
    offSince: undefined,
    offCount: 0,
    offRoute: false,
    uncertain: false,
  };
}

/** Call with fresh, accurate foreground fixes. Start without a previous match after a reroute. */
export function matchWalkingProgress(
  route: WalkingRoute,
  destination: MapCoordinate,
  fix: WalkingFix,
  previous?: WalkingProgress,
): WalkingProgress {
  if (previous?.timestamp !== undefined && fix.timestamp <= previous.timestamp) return previous;
  const geometry = geometryFor(route);
  const { distance, segments, length } = geometry;
  const elapsed = fix.timestamp - (previous?.timestamp ?? -Infinity);
  const continuous = elapsed <= MAX_GAP_MS;
  const last = previous?.offset ?? 0;
  const tolerance = Math.max(12, fix.accuracy);
  const maxMovement = tolerance + 3 * Math.min(10, elapsed / 1000);
  // A long gap or a previously observed jump may indicate genuine relocation.
  const reach = !previous ? tolerance : continuous && previous.pendingOffset === undefined ? maxMovement : undefined;
  const match = closestMatch(geometry, fix, last, reach);
  let offset = match.offset;
  const endpoint = route.coordinates[route.coordinates.length - 1];
  const toTarget = distance(fix.coordinate, destination);
  const snap = distance(endpoint, destination);
  const corridor = Math.max(25, fix.accuracy * 1.5);
  // Directions may end at the public road, some distance from the scene.
  // Let the user approach it without repeatedly routing back to the road.
  const nearTarget = toTarget <= ARRIVAL_METERS;
  const beyondRoad = previous?.approachingDestination && toTarget <= snap + corridor;
  const outside = !beyondRoad && match.gap > corridor && !(nearTarget && length - offset <= 25);
  const offSince = outside ? ((continuous ? previous?.offSince : undefined) ?? fix.timestamp) : undefined;
  const offCount = outside ? (continuous ? (previous?.offCount ?? 0) : 0) + 1 : 0;
  const offRoute = offSince !== undefined && offCount >= 3 && fix.timestamp - offSince >= 5_000;
  // An implausible jump along the path needs a second nearby reading. A
  // single fix at a later crossing must not accidentally skip several turns.
  const repeated =
    continuous && previous?.pendingOffset !== undefined && Math.abs(offset - previous.pendingOffset) < tolerance;
  const jump = !beyondRoad && !outside && !!previous && !repeated && Math.abs(offset - last) > maxMovement;
  const pendingOffset = jump ? offset : undefined;
  // A lone projection just past a junction would otherwise hide the turn, and
  // the backward jitter filter would then ignore the next corrected position.
  let pendingTurn: number | undefined;
  if (previous && continuous && !outside && !jump && !repeated && geometry.stepLength > 0) {
    const i = previous.nextStepIndex;
    const turn = ((geometry.stepEnds[i - 1] ?? 0) / geometry.stepLength) * length;
    if (
      i > 0 &&
      route.steps[i].type !== 'arrive' &&
      previous.pendingTurn !== i &&
      turn - last <= fix.accuracy &&
      offset - turn >= 2 &&
      offset - turn <= fix.accuracy
    )
      pendingTurn = i;
  }
  if (outside || jump || pendingTurn !== undefined || (offset < last && last - offset < tolerance)) offset = last;
  const closeToEndpoint = length - offset <= 10 && distance(fix.coordinate, endpoint) <= 15;
  const approachingDestination =
    !!beyondRoad ||
    (snap > ARRIVAL_METERS && !outside && !jump && (closeToEndpoint || (nearTarget && length - offset <= 25)));
  if (approachingDestination) offset = length;
  const candidate = !outside && !jump && nearTarget && length - offset <= 25;
  const nearDestination = candidate && fix.accuracy <= 20;
  const arrived = nearDestination && continuous && !!previous?.nearDestination;
  if (arrived) offset = length;

  let segmentIndex = 0;
  while (segmentIndex + 1 < segments.length && segments[segmentIndex + 1].offset <= offset) segmentIndex++;
  const segment = segments[segmentIndex];
  const t = segment.size ? clamp((offset - segment.offset) / segment.size) : 1;
  const a = route.coordinates[segmentIndex];
  const b = route.coordinates[segmentIndex + 1];
  const coordinate: MapCoordinate = [wrap(a[0] + t * wrap(b[0] - a[0])), a[1] + t * (b[1] - a[1])];
  // Stopping must not swing the camera from a GPS course back to the road.
  const course = fix.stationary ? (previous?.bearing ?? 0) : (fix.heading ?? bearing(segment.dx, segment.dy));

  const fraction = length > 0 ? clamp(offset / length) : 1;
  const step = stepProgress(route, geometry, fraction);
  const approachTime = route.distance ? (toTarget * route.duration) / route.distance : 0;
  return {
    coordinate,
    bearing: outside || jump ? (previous?.bearing ?? course) : course,
    segmentIndex,
    nextStepIndex: step.nextStepIndex,
    distanceToStep: approachingDestination ? toTarget : step.distanceToStep,
    fraction,
    remainingDistance: arrived ? 0 : approachingDestination ? toTarget : step.remainingDistance,
    remainingDuration: arrived ? 0 : approachingDestination ? approachTime : step.remainingDuration,
    approachingDestination: approachingDestination && !arrived,
    weakAtDestination: candidate && fix.accuracy > 20,
    arrived,
    offRoute,
    uncertain: jump || (outside && !offRoute),
    offset,
    timestamp: fix.timestamp,
    pendingOffset,
    pendingTurn,
    nearDestination,
    offSince,
    offCount,
  };
}
