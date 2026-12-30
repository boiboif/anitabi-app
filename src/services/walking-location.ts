import type { WalkingOriginResult } from '@/hooks/use-map-locate';
import { isValidGeo } from '@/lib/pilgrimage-navigation';
import type { WalkingFix } from '@/utils/walking-progress';
import {
  Accuracy,
  getForegroundPermissionsAsync,
  hasServicesEnabledAsync,
  watchPositionAsync,
  type LocationObject,
  type LocationSubscription,
} from 'expo-location';

export type WalkingLocationError = Exclude<Extract<WalkingOriginResult, { error: string }>['error'], 'cancelled'>;

type Callbacks = {
  onFix: (fix: WalkingFix) => void;
  onWeak: () => void;
  onError: (error: WalkingLocationError) => void;
};

// A preview can tolerate a coarser starting position than live turn guidance.
const MAX_ACCURACY_METERS = 30;
const MAX_AGE_MS = 10_000;
const MIN_COURSE_SPEED = 0.5;

async function accessError(): Promise<WalkingLocationError | undefined> {
  try {
    const [permission, enabled] = await Promise.all([getForegroundPermissionsAsync(), hasServicesEnabledAsync()]);
    if (permission.status !== 'granted') return 'permission';
    if (!enabled) return 'services';
    if (permission.android?.accuracy === 'coarse' || permission.ios?.accuracy === 'reduced') return 'weakAccuracy';
  } catch {
    return 'unavailable';
  }
}

/** Own one foreground subscription. Leaving the screen can precede the native watch handle. */
export function watchWalkingLocation(options: Callbacks): () => void {
  let callbacks: Callbacks | undefined = options;
  let subscription: LocationSubscription | undefined;
  let startedAt: number;
  let lastTimestamp = 0;
  let weak = false;
  let failed = false;
  const scheduleTimeout = () => setTimeout(() => fail('unavailable'), MAX_AGE_MS);
  let timer = scheduleTimeout();

  function detach() {
    clearTimeout(timer);
    subscription?.remove();
    subscription = undefined;
  }

  function stop() {
    callbacks = undefined;
    detach();
  }

  function fail(error: WalkingLocationError) {
    const notify = callbacks?.onError;
    stop();
    notify?.(error);
  }

  function markWeak() {
    if (!weak) callbacks?.onWeak();
    weak = true;
  }

  // Android can silently stop delivering updates when services are switched off.
  // Keep listening through temporary signal loss, checking access only when stale.
  async function checkStale() {
    if (!callbacks || failed) return;
    const checking = scheduleTimeout();
    timer = checking;
    markWeak();
    const error = await accessError();
    // A new good fix replaces this timer even if access checks are still pending.
    if (!callbacks || failed || timer !== checking) return;
    clearTimeout(timer);
    if (error) fail(error);
    else timer = setTimeout(checkStale, MAX_AGE_MS);
  }

  function receive({ timestamp, coords }: LocationObject) {
    const now = Date.now();
    if (
      !callbacks ||
      failed ||
      !Number.isFinite(timestamp) ||
      timestamp < startedAt ||
      timestamp <= lastTimestamp ||
      timestamp > now ||
      now - timestamp >= MAX_AGE_MS
    ) {
      return;
    }
    lastTimestamp = timestamp;
    const { latitude, longitude, accuracy, heading, speed } = coords;
    if (
      !isValidGeo([latitude, longitude], 'point') ||
      accuracy == null ||
      !Number.isFinite(accuracy) ||
      accuracy <= 0 ||
      accuracy > MAX_ACCURACY_METERS
    ) {
      markWeak();
      return;
    }
    weak = false;
    clearTimeout(timer);
    timer = setTimeout(checkStale, MAX_AGE_MS - (now - timestamp));
    const hasSpeed = speed != null && Number.isFinite(speed) && speed >= 0;
    callbacks.onFix({
      coordinate: [longitude, latitude],
      timestamp,
      accuracy,
      // Stationary fixes can report a default course of zero even while facing south.
      stationary: hasSpeed && speed < MIN_COURSE_SPEED,
      heading:
        hasSpeed && speed >= MIN_COURSE_SPEED && heading != null && heading >= 0 && heading < 360 ? heading : undefined,
    });
  }

  async function watchFailed() {
    if (!callbacks || failed) return;
    failed = true;
    detach();
    timer = scheduleTimeout();
    fail((await accessError()) ?? 'unavailable');
  }

  async function start() {
    const error = await accessError();
    if (!callbacks) return;
    if (error) return fail(error);
    startedAt = Date.now();
    try {
      const handle = await watchPositionAsync(
        {
          accuracy: Accuracy.BestForNavigation,
          distanceInterval: 0,
          timeInterval: 1000,
          mayShowUserSettingsDialog: false,
        },
        receive,
        watchFailed,
      );
      if (!callbacks || failed) handle.remove();
      else {
        subscription = handle;
        if (!lastTimestamp || weak) {
          clearTimeout(timer);
          timer = setTimeout(checkStale, MAX_AGE_MS);
        }
      }
    } catch {
      await watchFailed();
    }
  }

  void start();
  return stop;
}
