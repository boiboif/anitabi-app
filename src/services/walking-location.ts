import type { WalkingOriginResult } from '@/hooks/use-map-locate';
import { isValidGeo } from '@/lib/pilgrimage-navigation';
import { startAndroidFrameworkLocation } from '@/services/android-framework-location';
import type { WalkingFix } from '@/utils/walking-progress';
import {
  Accuracy,
  getForegroundPermissionsAsync,
  hasServicesEnabledAsync,
  watchPositionAsync,
  type LocationObject,
  type LocationSubscription,
} from 'expo-location';
import { Platform } from 'react-native';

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
const ANDROID_FALLBACK_DELAY_MS = 3000;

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

/** Own all foreground requests. Leaving the screen can precede the native watch handle. */
export function watchWalkingLocation(options: Callbacks): () => void {
  let callbacks: Callbacks | undefined = options;
  let subscription: LocationSubscription | undefined;
  let primaryFailed = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
  let framework: { stop?: () => void } | undefined;
  let startedAt: number;
  let lastTimestamp = 0;
  let lastWeakTimestamp = 0;
  let lastFixFromFramework = false;
  let weak = false;
  const scheduleTimeout = () => setTimeout(() => fail('unavailable'), MAX_AGE_MS);
  let timer = setTimeout(() => {
    // A hung primary setup is no longer fatal once a second watch is listening.
    if (framework) void checkStale();
    else fail('unavailable');
  }, MAX_AGE_MS);

  function stopFramework() {
    clearTimeout(fallbackTimer);
    const current = framework;
    framework = undefined;
    current?.stop?.();
  }

  function stop() {
    callbacks = undefined;
    clearTimeout(timer);
    stopFramework();
    subscription?.remove();
    subscription = undefined;
  }

  // Android's system switch can be on while Google Play services still considers
  // location disabled. Even a successfully registered Google watch can stay silent.
  function startFramework() {
    if (!callbacks || framework) return;
    const current: { stop?: () => void } = {};
    framework = current;
    const release = startAndroidFrameworkLocation(
      (fix) => {
        if (framework === current) receive(fix, true);
      },
      () => {
        if (framework !== current) return;
        stopFramework();
        if (primaryFailed) fail('unavailable');
      },
    );
    if (framework === current) current.stop = release;
    else release();
  }

  function armFallback() {
    if (Platform.OS !== 'android') return;
    stopFramework();
    fallbackTimer = setTimeout(startFramework, ANDROID_FALLBACK_DELAY_MS);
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
    if (!callbacks) return;
    const checking = scheduleTimeout();
    timer = checking;
    markWeak();
    const error = await accessError();
    // A new good fix replaces this timer even if access checks are still pending.
    if (!callbacks || timer !== checking) return;
    clearTimeout(timer);
    if (error) return fail(error);
    timer = setTimeout(checkStale, MAX_AGE_MS);
    // Retry a failed backup at the stale-check cadence while Google is silent.
    if (Platform.OS === 'android' && !framework) startFramework();
  }

  function receive({ timestamp, coords }: LocationObject, fromFramework = false) {
    const now = Date.now();
    if (
      !callbacks ||
      (!fromFramework && primaryFailed) ||
      !Number.isFinite(timestamp) ||
      timestamp < startedAt ||
      timestamp <= lastTimestamp ||
      timestamp < lastWeakTimestamp ||
      timestamp > now ||
      now - timestamp >= MAX_AGE_MS
    ) {
      return;
    }
    const { latitude, longitude, accuracy, heading, speed } = coords;
    if (
      !isValidGeo([latitude, longitude], 'point') ||
      accuracy == null ||
      !Number.isFinite(accuracy) ||
      accuracy <= 0 ||
      accuracy > MAX_ACCURACY_METERS
    ) {
      // Do not interrupt a fresh fix with a weak update from another provider.
      if (framework && lastTimestamp && !weak && fromFramework !== lastFixFromFramework) return;
      // Android can improve a weak sample at the same timestamp. Reject older
      // samples and never count an already accepted position a second time.
      if (Platform.OS === 'android') lastWeakTimestamp = timestamp;
      else lastTimestamp = timestamp;
      markWeak();
      return;
    }
    lastTimestamp = timestamp;
    lastFixFromFramework = fromFramework;
    if (!fromFramework) armFallback();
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
    if (!callbacks || primaryFailed) return;
    primaryFailed = true;
    clearTimeout(fallbackTimer);
    subscription?.remove();
    subscription = undefined;
    clearTimeout(timer);
    const checking = scheduleTimeout();
    timer = checking;
    const error = await accessError();
    if (!callbacks || timer !== checking) return;
    if (error || Platform.OS !== 'android') return fail(error ?? 'unavailable');
    clearTimeout(timer);
    timer = setTimeout(checkStale, Math.max(0, (lastTimestamp || startedAt) + MAX_AGE_MS - Date.now()));
    startFramework();
  }

  async function start() {
    const error = await accessError();
    if (!callbacks) return;
    if (error) return fail(error);
    startedAt = Date.now();
    armFallback();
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
      if (!callbacks || primaryFailed) handle.remove();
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
