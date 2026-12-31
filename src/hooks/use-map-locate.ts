import { Toast } from '@boiboif/react-native-toast';
import { locationManager, type Camera, type CameraStop, type Location as MapboxLocation } from '@rnmapbox/maps';
import {
  Accuracy,
  getForegroundPermissionsAsync,
  getLastKnownPositionAsync,
  hasServicesEnabledAsync,
  type LocationObject,
  type LocationSubscription,
  requestForegroundPermissionsAsync,
  watchPositionAsync,
} from 'expo-location';
import { startAndroidFrameworkLocation } from '@/services/android-framework-location';
import { useMapData } from '@/store/use-map-data';
import { useFocusEffect } from 'expo-router';
import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Platform } from 'react-native';
import { useTranslation } from 'react-i18next';

const CURRENT_LOCATION_TIMEOUT_MS = 10_000;
const FRESH_LOCATION_MAX_AGE_MS = 15_000;
const WALKING_MAX_ACCURACY_METERS = 50;
const LOCATION_TIMESTAMP_FUTURE_TOLERANCE_MS = 5_000;
const PROVIDER_STALE_AFTER_MS = 60_000;
const PROVIDER_RECOVERY_COOLDOWN_MS = 60_000;
const PROVIDER_WATCHDOG_INTERVAL_MS = 15_000;
const CAMERA_ANIMATION_DURATION_MS = 1000;

type LocationSnapshot = {
  location: MapboxLocation;
  receivedAt: number;
};

type FrameworkWatch = { stop?: () => void; fix?: MapboxLocation };

export type WalkingOriginResult =
  | { origin: [number, number] }
  | { error: 'permission' | 'services' | 'weakAccuracy' | 'unavailable' | 'cancelled' };

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error('Location request timed out')), timeoutMs);
  });

  return Promise.race([promise, timeout]).finally(() => {
    if (timeoutId) clearTimeout(timeoutId);
  });
}

function isValidLocation(location: MapboxLocation | null): location is MapboxLocation {
  if (!location) return false;

  const { latitude, longitude } = location.coords;
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  );
}

function getLocationTimestamp(location: MapboxLocation): number | null {
  return typeof location.timestamp === 'number' && Number.isFinite(location.timestamp) ? location.timestamp : null;
}

function isFreshLocation(location: MapboxLocation, now = Date.now()) {
  const timestamp = getLocationTimestamp(location);
  if (timestamp === null) return false;

  const age = now - timestamp;
  return age >= -LOCATION_TIMESTAMP_FUTURE_TOLERANCE_MS && age <= FRESH_LOCATION_MAX_AGE_MS;
}

function toMapLocation({ timestamp, coords: { latitude, longitude, accuracy } }: LocationObject): MapboxLocation {
  return { timestamp, coords: { latitude, longitude, accuracy: accuracy ?? undefined } };
}

// Android RNMapbox can replay an old JS fix and suppress updates while stationary.
async function readSystemLocation(offer: (location: MapboxLocation) => void, requiredAccuracy?: number) {
  try {
    const fix = await getLastKnownPositionAsync({
      maxAge: FRESH_LOCATION_MAX_AGE_MS,
      requiredAccuracy,
    });
    if (!fix) return;
    const location = toMapLocation(fix);
    if (isValidLocation(location) && isFreshLocation(location)) offer(location);
  } catch {
    // Live fixes remain available even when the system cache cannot be read.
  }
}

// A foreground watch can be removed on cancellation, unlike a one-shot native
// current-position request. A callback can arrive before its handle resolves.
function startSystemLocate(onFix: (location: MapboxLocation) => void) {
  let receive: typeof onFix | undefined = onFix;
  let subscription: LocationSubscription | undefined;
  const offer = (location: MapboxLocation) => {
    if (receive && isValidLocation(location) && isFreshLocation(location)) receive(location);
  };
  void readSystemLocation(offer);
  void watchPositionAsync(
    { accuracy: Accuracy.High, distanceInterval: 0, timeInterval: 1000, mayShowUserSettingsDialog: false },
    (fix) => offer(toMapLocation(fix)),
  ).then(
    (handle) => {
      if (receive) subscription = handle;
      else handle.remove();
    },
    () => { /* The cache and Mapbox can still supply a fix. */ },
  );
  return () => {
    receive = undefined;
    subscription?.remove();
  };
}

export function useMapLocate(
  cameraRef: RefObject<Camera | null>,
  onCameraAnimationStart?: (duration: number, orientation?: Pick<CameraStop, 'heading' | 'pitch'>) => void,
  requestOnFocus = true,
  suspended = false,
) {
  const { t } = useTranslation();
  const latestSnapshotRef = useRef<LocationSnapshot | null>(null);
  // A one-shot Expo result can center the camera but cannot drive followPuck.
  const latestSystemFixRef = useRef<MapboxLocation | null>(null);
  const frameworkWatchRef = useRef<FrameworkWatch | null>(null);
  const [androidPuckCoordinate, setAndroidPuckCoordinate] = useState<[number, number]>();
  const pendingLocationResolversRef = useRef(new Set<(location: MapboxLocation) => void>());
  const locateRevisionRef = useRef(0);
  const cancelLocationWaitRef = useRef<(() => void) | null>(null);
  const cancelWalkingOriginRef = useRef<(() => void) | null>(null);
  const pendingPermissionRef = useRef<ReturnType<typeof requestForegroundPermissionsAsync> | null>(null);
  const isSubscribedRef = useRef(false);
  const isFocusedRef = useRef(false);
  const isMountedRef = useRef(true);
  const hasLocationPermissionRef = useRef(false);
  const locatingRef = useRef<'pending' | 'permission' | null>(null);
  const focusStartedAtRef = useRef(0);
  const lastProviderRecoveryAtRef = useRef(0);
  const [isLocating, setIsLocating] = useState(false);
  const [isLocationPuckActive, setIsLocationPuckActive] = useState(false);
  const [locationPuckRevision, setLocationPuckRevision] = useState(0);

  // A native permission prompt outlives the action that requested it.
  const requestPermission = useCallback(() => {
    pendingPermissionRef.current ??= requestForegroundPermissionsAsync().finally(() => {
      pendingPermissionRef.current = null;
    });
    return pendingPermissionRef.current;
  }, []);

  const cancelPendingCameraMovement = useCallback(() => {
    if (!locatingRef.current && !cancelLocationWaitRef.current) return;
    locateRevisionRef.current++;
    cancelLocationWaitRef.current?.();
    cancelLocationWaitRef.current = null;
    locatingRef.current = null;
    if (isMountedRef.current) setIsLocating(false);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const moveToLocation = useCallback(
    (location: MapboxLocation, resetOrientation = false) => {
      const camera = cameraRef.current;
      if (!camera) return false;
      const orientation = resetOrientation ? { heading: 0, pitch: 0 } : undefined;
      onCameraAnimationStart?.(CAMERA_ANIMATION_DURATION_MS, orientation);
      camera.setCamera({
        centerCoordinate: [location.coords.longitude, location.coords.latitude],
        zoomLevel: 15,
        ...orientation,
        animationMode: 'flyTo',
        animationDuration: CAMERA_ANIMATION_DURATION_MS,
      });
      return true;
    },
    [cameraRef, onCameraAnimationStart],
  );

  const stopFrameworkLocation = useCallback(() => {
    const watch = frameworkWatchRef.current;
    if (!watch) return;
    frameworkWatchRef.current = null;
    watch.stop?.();
    if (isMountedRef.current) setAndroidPuckCoordinate(undefined);
  }, []);

  // On some Android devices Google Play services still believes location is off
  // after an overnight power-saving cycle. Mapbox and legacy Expo both use it.
  // Share one independent foreground source between the puck, locate and preview.
  const startFrameworkLocation = useCallback(() => {
    if (
      Platform.OS !== 'android' ||
      frameworkWatchRef.current ||
      !isFocusedRef.current ||
      !hasLocationPermissionRef.current ||
      AppState.currentState !== 'active'
    ) {
      return;
    }

    const watch: FrameworkWatch = {};
    frameworkWatchRef.current = watch;
    const stop = startAndroidFrameworkLocation(
      (fix) => {
        if (frameworkWatchRef.current !== watch || AppState.currentState !== 'active') return;
        const location = toMapLocation(fix);
        const { longitude, latitude } = location.coords;
        if (!isValidLocation(location) || !isFreshLocation(location) || (latitude === 0 && longitude === 0)) return;
        watch.fix = location;
        setAndroidPuckCoordinate((previous) =>
          previous?.[0] === longitude && previous[1] === latitude ? previous : [longitude, latitude],
        );
        pendingLocationResolversRef.current.forEach((resolve) => resolve(location));
      },
      () => {
        if (frameworkWatchRef.current === watch) stopFrameworkLocation();
      },
    );
    if (frameworkWatchRef.current === watch) watch.stop = stop;
    else stop();
  }, [stopFrameworkLocation]);

  const handleLocationUpdate = useCallback((location: MapboxLocation) => {
    if (!isValidLocation(location)) return;
    const now = Date.now();
    const current = latestSnapshotRef.current?.location;
    const previousTime = current ? getLocationTimestamp(current) : null;
    const timestamp = getLocationTimestamp(location);
    if (timestamp !== null && timestamp > now + LOCATION_TIMESTAMP_FUTURE_TOLERANCE_MS) return;
    if (previousTime !== null && (timestamp === null || timestamp < previousTime)) return;
    // RNMapbox also emits the last position on heading changes. Replaying it
    // must neither keep the watchdog alive nor consume a pending correction.
    if (
      current &&
      timestamp === previousTime &&
      current.coords.latitude === location.coords.latitude &&
      current.coords.longitude === location.coords.longitude &&
      current.coords.accuracy === location.coords.accuracy
    ) return;

    latestSnapshotRef.current = { location, receivedAt: now };
    if (isFreshLocation(location, now)) {
      const framework = frameworkWatchRef.current?.fix;
      // A slightly older but more accurate fix can still satisfy a pending walk.
      // It must not displace the newer puck on the map.
      pendingLocationResolversRef.current.forEach((resolve) => resolve(location));
      if (framework && (getLocationTimestamp(framework) ?? 0) > (timestamp ?? 0)) return;
      if (!pendingLocationResolversRef.current.size) stopFrameworkLocation();
    }
  }, [stopFrameworkLocation]);

  const startLocationUpdates = useCallback(() => {
    if (!isSubscribedRef.current) {
      lastProviderRecoveryAtRef.current = Date.now();
      locationManager.addListener(handleLocationUpdate);
      isSubscribedRef.current = true;
    }

    // addListener normally starts the native manager. Calling start is also needed
    // after Android suspended the provider while this JS listener stayed registered.
    locationManager.start(0);
  }, [handleLocationUpdate]);

  const stopLocationUpdates = useCallback(() => {
    if (!isSubscribedRef.current) return;

    locationManager.removeListener(handleLocationUpdate);
    isSubscribedRef.current = false;
  }, [handleLocationUpdate]);

  const recoverLocationProvider = useCallback(
    ({ rebind = false, remountPuck = false }: { rebind?: boolean; remountPuck?: boolean } = {}) => {
      if (!isFocusedRef.current || !hasLocationPermissionRef.current || AppState.currentState !== 'active') return;

      const now = Date.now();
      if (rebind && now - lastProviderRecoveryAtRef.current < PROVIDER_RECOVERY_COOLDOWN_MS) return;

      // Reapplying the same displacement does not restart RNMapbox. Rebind
      // only our listener on a watchdog expiry, leaving other consumers alone.
      if (rebind) stopLocationUpdates();
      startLocationUpdates();
      locationManager.setMinDisplacement(0);

      if (remountPuck && isMountedRef.current) {
        setLocationPuckRevision((revision) => revision + 1);
      }
    },
    [startLocationUpdates, stopLocationUpdates],
  );

  const cacheLastKnownLocation = useCallback(async () => {
    try {
      const cachedLocation = await locationManager.getLastKnownLocation();
      if (isFocusedRef.current && isValidLocation(cachedLocation)) {
        handleLocationUpdate(cachedLocation);
      }
    } catch {
      // Cached data is only a fast path; live updates remain authoritative.
    }
  }, [handleLocationUpdate]);

  useFocusEffect(
    useCallback(() => {
      // Real-time guidance owns its own foreground location subscription.
      if (suspended) return;
      let cancelled = false;
      let stopWaitingForMapData: (() => void) | null = null;
      isFocusedRef.current = true;
      focusStartedAtRef.current = Date.now();

      const waitForMapDataStart = () =>
        new Promise<void>((resolve) => {
          if (useMapData.getState().status !== 'idle') {
            resolve();
            return;
          }

          const unsubscribe = useMapData.subscribe((state) => {
            if (state.status !== 'idle') finish();
          });
          const finish = () => {
            unsubscribe();
            stopWaitingForMapData = null;
            resolve();
          };
          stopWaitingForMapData = finish;
          if (useMapData.getState().status !== 'idle') finish();
        });

      const activateLocation = async () => {
        try {
          let { status } = await getForegroundPermissionsAsync();
          if (cancelled || !isFocusedRef.current) return;
          if (status !== 'granted' && requestOnFocus) {
            // A native permission dialog pauses requestAnimationFrame. Let the
            // root start map data before showing it on a fresh install.
            await waitForMapDataStart();
            if (cancelled || !isFocusedRef.current) return;
            ({ status } = await requestPermission());
          }
          if (cancelled || !isFocusedRef.current) return;

          hasLocationPermissionRef.current = status === 'granted';
          setIsLocationPuckActive(status === 'granted' && AppState.currentState === 'active');
          if (status !== 'granted') return;

          recoverLocationProvider();
          await cacheLastKnownLocation();
        } catch {
          if (!cancelled && isMountedRef.current) setIsLocationPuckActive(false);
        }
      };

      void activateLocation();

      let previousAppState = AppState.currentState;
      const appStateSubscription = AppState.addEventListener('change', (nextAppState) => {
        const becameActive = previousAppState !== 'active' && nextAppState === 'active';
        previousAppState = nextAppState;

        if (nextAppState !== 'active') {
          if (locatingRef.current !== 'permission') cancelPendingCameraMovement();
          stopFrameworkLocation();
          if (isMountedRef.current) setIsLocationPuckActive(false);
          return;
        }

        if (becameActive && hasLocationPermissionRef.current) {
          if (isMountedRef.current) setIsLocationPuckActive(true);
          recoverLocationProvider({ remountPuck: true });
          void cacheLastKnownLocation();
        }
      });

      const watchdogId = setInterval(() => {
        if (!isFocusedRef.current || !hasLocationPermissionRef.current || AppState.currentState !== 'active') return;

        const lastReceivedAt = latestSnapshotRef.current?.receivedAt ?? focusStartedAtRef.current;
        if (!latestSnapshotRef.current || !isFreshLocation(latestSnapshotRef.current.location)) {
          startFrameworkLocation();
        }
        if (Date.now() - lastReceivedAt >= PROVIDER_STALE_AFTER_MS) {
          recoverLocationProvider({ rebind: true });
        }
      }, PROVIDER_WATCHDOG_INTERVAL_MS);

      return () => {
        cancelled = true;
        stopWaitingForMapData?.();
        isFocusedRef.current = false;
        cancelPendingCameraMovement();
        cancelWalkingOriginRef.current?.();
        clearInterval(watchdogId);
        appStateSubscription.remove();
        stopFrameworkLocation();
        stopLocationUpdates();
        pendingLocationResolversRef.current.clear();
        if (isMountedRef.current) {
          setIsLocationPuckActive(false);
        }
      };
    }, [
      cacheLastKnownLocation,
      cancelPendingCameraMovement,
      recoverLocationProvider,
      requestOnFocus,
      suspended,
      requestPermission,
      startFrameworkLocation,
      stopFrameworkLocation,
      stopLocationUpdates,
    ]),
  );

  const waitForFreshLocation = useCallback((accept?: (location: MapboxLocation) => boolean) => {
    let resolveNextLocation!: (location: MapboxLocation | null) => void;
    const nextLocationPromise = new Promise<MapboxLocation | null>((resolve) => {
      resolveNextLocation = resolve;
    });
    const waiters = pendingLocationResolversRef.current;
    const offer = (location: MapboxLocation) => {
      if (!waiters.has(offer) || (accept && !accept(location))) return;
      waiters.delete(offer);
      resolveNextLocation(location);
    };
    waiters.add(offer);

    for (const location of [frameworkWatchRef.current?.fix, latestSnapshotRef.current?.location]) {
      if (location && isFreshLocation(location)) offer(location);
    }

    return {
      offer,
      needsFix: waiters.has(offer),
      promise: withTimeout(nextLocationPromise, CURRENT_LOCATION_TIMEOUT_MS),
      cancel: () => {
        waiters.delete(offer);
        resolveNextLocation(null);
      },
    };
  }, []);

  async function getWalkingOrigin(signal: AbortSignal): Promise<WalkingOriginResult> {
    const cancelled = { error: 'cancelled' } as const;
    if (signal.aborted || !isFocusedRef.current || AppState.currentState !== 'active') return cancelled;
    cancelPendingCameraMovement();
    cancelWalkingOriginRef.current?.();

    // Race native calls too: the OS cannot dismiss a permission sheet when the preview closes.
    let didCancel = false;
    let cancel!: () => void;
    const stopped = new Promise<null>((resolve) => {
      cancel = () => {
        didCancel = true;
        resolve(null);
      };
    });
    cancelWalkingOriginRef.current = cancel;
    signal.addEventListener('abort', cancel);
    let requestingPermission = false;
    let resume: (() => void) | undefined;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') resume?.();
      else if (!requestingPermission) cancel();
    });
    let pending: ReturnType<typeof waitForFreshLocation> | undefined;
    let weakAccuracy = false;
    try {
      let permission = await Promise.race([getForegroundPermissionsAsync(), stopped]);
      if (!permission || didCancel) return cancelled;
      if (permission.status !== 'granted' && permission.canAskAgain !== false) {
        requestingPermission = true;
        permission = await Promise.race([requestPermission(), stopped]);
        if (!permission || didCancel) return cancelled;
        // On Android the permission Activity may resolve before the app resumes.
        if (AppState.currentState !== 'active') {
          const active = new Promise<void>((resolve) => {
            resume = resolve;
          });
          await Promise.race([active, stopped]);
          if (didCancel || AppState.currentState !== 'active') return cancelled;
        }
        requestingPermission = false;
      }
      hasLocationPermissionRef.current = permission.status === 'granted';
      if (!hasLocationPermissionRef.current) {
        stopFrameworkLocation();
        setIsLocationPuckActive(false);
        return { error: 'permission' };
      }
      const enabled = await Promise.race([hasServicesEnabledAsync(), stopped]);
      if (didCancel) return cancelled;
      if (!enabled) {
        stopFrameworkLocation();
        return { error: 'services' };
      }
      if (permission.android?.accuracy === 'coarse' || permission.ios?.accuracy === 'reduced') {
        return { error: 'weakAccuracy' };
      }

      setIsLocationPuckActive(true);
      startLocationUpdates();
      pending = waitForFreshLocation(({ coords: { latitude, longitude, accuracy } }) => {
        if (latitude === 0 && longitude === 0) return false;
        if (typeof accuracy === 'number' && accuracy > 0 && accuracy <= WALKING_MAX_ACCURACY_METERS) return true;
        weakAccuracy = true;
        return false;
      });
      if (pending.needsFix) {
        recoverLocationProvider();
        void cacheLastKnownLocation();
        if (Platform.OS === 'android') {
          startFrameworkLocation();
          void readSystemLocation(pending.offer, WALKING_MAX_ACCURACY_METERS);
        }
      }
      const location = await Promise.race([pending.promise, stopped]);
      if (!location || didCancel || AppState.currentState !== 'active') return cancelled;
      return { origin: [location.coords.latitude, location.coords.longitude] };
    } catch {
      return didCancel ? cancelled : { error: weakAccuracy ? 'weakAccuracy' : 'unavailable' };
    } finally {
      pending?.cancel();
      signal.removeEventListener('abort', cancel);
      subscription.remove();
      if (cancelWalkingOriginRef.current === cancel) cancelWalkingOriginRef.current = null;
    }
  }

  const handleLocate = useCallback(async ({ resetOrientation = false }: { resetOrientation?: boolean } = {}) => {
    if (locatingRef.current || !isFocusedRef.current || AppState.currentState !== 'active') return false;
    locatingRef.current = 'pending';
    const revision = ++locateRevisionRef.current;
    cancelLocationWaitRef.current?.();
    setIsLocating(true);
    const isCurrent = () => locateRevisionRef.current === revision;

    try {
      let { status } = await withTimeout(getForegroundPermissionsAsync(), CURRENT_LOCATION_TIMEOUT_MS);
      if (!isCurrent()) return false;
      if (status !== 'granted') {
        // Android permission requests can pause/resume the Activity even when already granted.
        locatingRef.current = 'permission';
        ({ status } = await requestPermission());
        if (!isCurrent()) return false;
        // The permission Activity can finish before the host resumes.
        if (AppState.currentState !== 'active') {
          let resume!: () => void;
          const active = new Promise<void>((resolve) => { resume = resolve; });
          const listener = AppState.addEventListener('change', (state) => {
            if (state === 'active') resume();
          });
          cancelLocationWaitRef.current = resume;
          try {
            await withTimeout(active, CURRENT_LOCATION_TIMEOUT_MS);
          } finally {
            listener.remove();
            if (cancelLocationWaitRef.current === resume) cancelLocationWaitRef.current = null;
          }
          if (!isCurrent()) return false;
        }
        locatingRef.current = 'pending';
      }
      hasLocationPermissionRef.current = status === 'granted';
      if (status !== 'granted') {
        stopFrameworkLocation();
        setIsLocationPuckActive(false);
        Alert.alert(
          t('locationPermissionDenied', { defaultValue: '位置权限被拒绝' }),
          t('allowLocationAccessInSettingsToUseThisFeature', {
            defaultValue: '请在设置中允许访问位置信息以使用此功能。',
          }),
        );
        return false;
      }

      const servicesEnabled = await withTimeout(hasServicesEnabledAsync(), CURRENT_LOCATION_TIMEOUT_MS);
      if (!isCurrent() || AppState.currentState !== 'active') return false;
      if (!servicesEnabled) {
        stopFrameworkLocation();
        Alert.alert(
          t('locationServicesAreOff', { defaultValue: '定位服务未开启' }),
          t('turnOnLocationServicesAndTryAgain', { defaultValue: '请先开启手机定位服务后重试。' }),
        );
        return false;
      }

      // Keep button recovery separate from remounting the visible puck.
      if (isMountedRef.current) setIsLocationPuckActive(true);
      startLocationUpdates();

      const puck = frameworkWatchRef.current?.fix ?? latestSnapshotRef.current?.location;
      const system = latestSystemFixRef.current;
      const latest = system && (!puck || (system.timestamp ?? 0) > (puck.timestamp ?? 0)) ? system : puck;
      if (latest && isFreshLocation(latest)) return moveToLocation(latest, resetOrientation);

      recoverLocationProvider();

      // Start the deadline before asking for any cache. On Android a null
      // native Mapbox cache can leave getLastKnownLocation pending forever.
      return await new Promise<boolean>((resolve) => {
        const waiters = pendingLocationResolversRef.current;
        let stopSystemLocate: (() => void) | undefined;
        let stopped = false;
        let provisional = false;
        const timeout = setTimeout(() => {
          if (!provisional && isCurrent() && isFocusedRef.current) {
            Toast.show(t('unableToGetYourLocationPleaseTryAgainLater', { defaultValue: '暂时无法获取当前位置，请稍后重试' }));
          }
          stop();
        }, CURRENT_LOCATION_TIMEOUT_MS);

        function stop(moved = false) {
          if (stopped) return;
          stopped = true;
          clearTimeout(timeout);
          waiters.delete(center);
          stopSystemLocate?.();
          if (cancelLocationWaitRef.current === stop) cancelLocationWaitRef.current = null;
          if (!provisional) resolve(moved);
          else if (isCurrent() && isMountedRef.current) setIsLocating(false);
        }

        function center(location: MapboxLocation) {
          if (stopped || !isCurrent()) return;
          stop(moveToLocation(location, resetOrientation));
        }

        // Keep the original deadline after a provisional flight. Only a fresh
        // position can complete the correction, even when heading events replay.
        function centerProvisionally(location: MapboxLocation) {
          provisional = moveToLocation(location, resetOrientation);
          if (provisional) resolve(true);
          else stop();
        }

        cancelLocationWaitRef.current = stop;
        waiters.add(center);
        if (latest) {
          centerProvisionally(latest);
        } else {
          void locationManager.getLastKnownLocation().then((location) => {
            if (stopped || !isCurrent() || !isValidLocation(location)) return;
            handleLocationUpdate(location);
            const cached = latestSnapshotRef.current?.location;
            if (!stopped && cached) centerProvisionally(cached);
          }, () => { /* A cache miss does not cancel live updates. */ });
        }

        if (!stopped && Platform.OS === 'android') {
          startFrameworkLocation();
          if (stopped) return;
          stopSystemLocate = startSystemLocate((location) => {
            latestSystemFixRef.current = location;
            center(location);
          });
          if (stopped) stopSystemLocate();
        }
      });
    } catch {
      if (isCurrent()) {
        Alert.alert(
          t('couldNotDetermineLocation', { defaultValue: '定位失败' }),
          t('unableToGetYourLocationCheckThatLocationServicesAreAvailable', {
            defaultValue: '无法获取当前位置，请检查位置服务是否可用。',
          }),
        );
      }
      return false;
    } finally {
      if (isCurrent()) {
        locatingRef.current = null;
        // A provisional flight resolves the camera command before the fix arrives.
        // Its wait still owns the spinner until it finishes or is cancelled.
        if (!cancelLocationWaitRef.current && isMountedRef.current) setIsLocating(false);
      }
    }
  }, [
    handleLocationUpdate,
    moveToLocation,
    recoverLocationProvider,
    requestPermission,
    startFrameworkLocation,
    startLocationUpdates,
    stopFrameworkLocation,
    t,
  ]);

  return {
    getWalkingOrigin,
    handleLocate,
    hasFreshLocation() {
      const location = frameworkWatchRef.current?.fix ?? latestSnapshotRef.current?.location;
      return !!location && isFreshLocation(location);
    },
    cancelPendingCameraMovement,
    isLocating,
    isLocationPuckActive,
    androidPuckCoordinate,
    locationPuckRevision,
  };
}
