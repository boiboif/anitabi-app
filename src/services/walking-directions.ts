import Constants from 'expo-constants';
import { fetch } from 'expo/fetch';

import { isValidGeo } from '@/lib/pilgrimage-navigation';
import { distanceMeters, isValidCoordinate } from '@/utils/plan-point-distances';

const WALKING_URL = 'https://api.mapbox.com/directions/v5/mapbox/walking';
export const WALKING_LIMIT_KM = 10;
const WALKING_LIMIT_METERS = WALKING_LIMIT_KM * 1000;
const REQUEST_TIMEOUT_MS = 15_000;

type WalkingRequest = {
  origin: readonly [latitude: number, longitude: number];
  destination: readonly [latitude: number, longitude: number];
  language: string;
  signal: AbortSignal;
};

/** GeoJSON order, distance in meters and duration in seconds. */
type WalkingSection = {
  coordinates: [longitude: number, latitude: number][];
  distance: number;
  duration: number;
};

export type WalkingStep = WalkingSection & {
  mode: 'walking';
  instruction: string;
  type: string;
  modifier?: string;
};

export type WalkingRoute = WalkingSection & { steps: WalkingStep[] };

export type WalkingRouteErrorCode =
  | 'invalidCoordinates'
  | 'tooFar'
  | 'configuration'
  | 'network'
  | 'timeout'
  | 'noRoute'
  | 'rateLimited'
  | 'service'
  | 'cancelled';

export class WalkingRouteError extends Error {
  readonly code: WalkingRouteErrorCode;

  constructor(code: WalkingRouteErrorCode) {
    super(code);
    this.name = 'WalkingRouteError';
    this.code = code;
  }
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new WalkingRouteError('service');
  return value as Record<string, unknown>;
}

function isPosition(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && isValidCoordinate(value[1], value[0]);
}

function parseSection({ geometry, distance, duration }: Record<string, unknown>): WalkingSection {
  const { type, coordinates } = record(geometry);
  if (
    type !== 'LineString' ||
    !Array.isArray(coordinates) ||
    coordinates.length < 2 ||
    !coordinates.every(isPosition) ||
    typeof distance !== 'number' ||
    !Number.isFinite(distance) ||
    distance < 0 ||
    typeof duration !== 'number' ||
    !Number.isFinite(duration) ||
    duration < 0
  ) {
    throw new WalkingRouteError('service');
  }
  return { coordinates, distance, duration };
}

// Mapbox can mix English fork templates and driving verbs into Chinese walking directions.
function walkingInstruction(instruction: string, type: string): string {
  if (type === 'fork') {
    const keep = /^Keep ([左右]) at (.+?)[.。]?$/.exec(instruction);
    if (keep) return `在 ${keep[2]} 的岔路口靠${keep[1]}走。`;
  }
  return instruction
    .replace(/^继续在(.+)上行驶[。.]?$/, '沿$1继续步行。')
    .replace(/^岔路口保持([左右])侧行驶[。.]?$/, '在岔路口靠$1走。');
}

function parseStep(value: unknown): WalkingStep {
  const step = record(value);
  // Even the walking profile can return ferry or unaccessible segments.
  if (typeof step.mode !== 'string' || !step.mode) throw new WalkingRouteError('service');
  if (step.mode !== 'walking') throw new WalkingRouteError('noRoute');
  const { instruction, type, modifier } = record(step.maneuver);
  if (typeof instruction !== 'string' || !instruction.trim() || typeof type !== 'string' || !type) {
    throw new WalkingRouteError('service');
  }
  return {
    ...parseSection(step),
    mode: step.mode,
    instruction: walkingInstruction(instruction, type),
    type,
    modifier: typeof modifier === 'string' ? modifier : undefined,
  };
}

function parseRoute(value: unknown): WalkingRoute {
  const { code, routes } = record(value);
  // Mapbox also returns HTTP 200 when no walkable route or road segment exists.
  if (code === 'NoRoute' || code === 'NoSegment') throw new WalkingRouteError('noRoute');
  if (code !== 'Ok' || !Array.isArray(routes)) throw new WalkingRouteError('service');
  if (!routes.length) throw new WalkingRouteError('noRoute');
  const route = record(routes[0]);
  if (!Array.isArray(route.legs) || route.legs.length !== 1) throw new WalkingRouteError('service');
  const { steps } = record(route.legs[0]);
  if (!Array.isArray(steps) || !steps.length) throw new WalkingRouteError('service');
  const section = parseSection(route);
  // A detour can put a nearby destination outside the walking range.
  if (section.distance > WALKING_LIMIT_METERS) throw new WalkingRouteError('tooFar');
  return { ...section, steps: steps.map(parseStep) };
}

async function requestRoute(token: string, body: string, signal: AbortSignal): Promise<WalkingRoute> {
  // Mapbox supports form POST. Keep the user's location and destination out of URLs.
  const response = await fetch(`${WALKING_URL}?access_token=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    credentials: 'omit',
    body,
    signal,
  });
  if (response.status === 401 || response.status === 403) throw new WalkingRouteError('configuration');
  if (response.status === 429) throw new WalkingRouteError('rateLimited');
  if (!response.ok) throw new WalkingRouteError('service');
  return parseRoute(await response.json());
}

export async function getWalkingRoute({
  origin,
  destination,
  language,
  signal,
}: WalkingRequest): Promise<WalkingRoute> {
  if (signal.aborted) throw new WalkingRouteError('cancelled');
  if (!isValidGeo(origin, 'point') || !isValidGeo(destination, 'point'))
    throw new WalkingRouteError('invalidCoordinates');
  if (distanceMeters(...origin, ...destination) > WALKING_LIMIT_METERS) throw new WalkingRouteError('tooFar');
  const token = Constants.expoConfig?.extra?.mapboxAccessToken;
  if (typeof token !== 'string' || !token.trim()) throw new WalkingRouteError('configuration');

  const locale = language.toLowerCase().split('-')[0];
  const instructions = locale === 'ja' || locale === 'en' ? locale : 'zh-CN';
  const coordinates = `${origin[1]},${origin[0]};${destination[1]},${destination[0]}`;
  const body = `coordinates=${coordinates}&exclude=ferry&steps=true&overview=full&geometries=geojson&language=${instructions}`;

  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort);
  const timer = setTimeout(abort, REQUEST_TIMEOUT_MS);
  // Settle even if native fetch or the response stream is slow to acknowledge cancellation.
  const interrupted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () =>
      reject(new WalkingRouteError(signal.aborted ? 'cancelled' : 'timeout')),
    );
  });
  try {
    return await Promise.race([requestRoute(token, body, controller.signal), interrupted]);
  } catch (error) {
    if (error instanceof WalkingRouteError) throw error;
    // Transport errors can contain the request URL. Never forward them to the UI or diagnostics.
    throw new WalkingRouteError(error instanceof SyntaxError ? 'service' : 'network');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}
