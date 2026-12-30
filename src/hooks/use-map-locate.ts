import { Toast } from '@boiboif/react-native-toast';
import { locationManager, type Camera, type CameraStop, type Location as MapboxLocation } from '@rnmapbox/maps';
import {
  getForegroundPermissionsAsync,
  getLastKnownPositionAsync,
  hasServicesEnabledAsync,
  requestForegroundPermissionsAsync,
} from 'expo-location';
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

// Android RNMapbox can replay an old JS fix and suppress updates while stationary.
// The system cache is an independent source for this walk only.
async function readSystemWalkingLocation(offer: (location: MapboxLocation) => void) {
  try {
    const fix = await getLastKnownPositionAsync({
      maxAge: FRESH_LOCATION_MAX_AGE_MS,
      requiredAccuracy: WALKING_MAX_ACCURACY_METERS,
    });
    if (!fix) return;
    const { latitude, longitude, accuracy } = fix.coords;
    const location = { timestamp: fix.timestamp, coords: { latitude, longitude, accuracy: accuracy ?? undefined } };
    if (isValidLocation(location) && isFreshLocation(location)) offer(location);
  } catch {
    // Live fixes remain available even when the system cache cannot be read.
  }
}

export function useMapLocate(
  cameraRef: RefObject<Camera | null>,
  onCameraAnimationStart?: (duration: number, orientation?: Pick<CameraStop, 'heading' | 'pitch'>) => void,
  requestOnFocus = true,
  suspended = false,
) {
  const { t } = useTranslation();
  const latestSnapshotRef = useRef<LocationSnapshot | null>(null);
  const pendingLocationResolversRef = useRef(new Set<(location: MapboxLocation) => void>());
  const pendingRefinementRef = useRef<{ until: number; resetOrientation: boolean } | null>(null);
  const locateRevisionRef = useRef(0);
  const cancelLocationWaitRef = useRef<(() => void) | null>(null);
  const cancelWalkingOriginRef = useRef<(() => void) | null>(null);
  const pendingPermissionRef = useRef<ReturnType<typeof requestForegroundPermissionsAsync> | null>(null);
  const isSubscribedRef = useRef(false);
  const isFocusedRef = useRef(false);
  const isMountedRef = useRef(true);
  const hasLocationPermissionRef = useRef(false);
  const locatingRef = useRef(false);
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
    locateRevisionRef.current++;
    pendingRefinementRef.current = null;
    cancelLocationWaitRef.current?.();
    cancelLocationWaitRef.current = null;
    locatingRef.current = false;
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

  const handleLocationUpdate = useCallback(
    (location: MapboxLocation) => {
      if (!isValidLocation(location)) return;

      const currentLocation = latestSnapshotRef.current?.location;
      const currentTimestamp = currentLocation ? getLocationTimestamp(currentLocation) : null;
      const nextTimestamp = getLocationTimestamp(location);
      if (currentTimestamp !== null && nextTimestamp !== null && nextTimestamp < currentTimestamp) return;

      const now = Date.now();
      latestSnapshotRef.current = { location, receivedAt: now };

      const refinement = pendingRefinementRef.current;
      if (refinement) {
        pendingRefinementRef.current = null;
        // A live fix can replace the flight before its heading and pitch have settled.
        if (refinement.until >= now) moveToLocation(location, refinement.resetOrientation);
      }

      if (isFreshLocation(location, now)) {
        pendingLocationResolversRef.current.forEach((resolve) => resolve(location));
      }
    },
    [moveToLocation],
  );

  const startLocationUpdates = useCallback(() => {
    if (!isSubscribedRef.current) {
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
    ({ force = false, remountPuck = false }: { force?: boolean; remountPuck?: boolean } = {}) => {
      if (!isFocusedRef.current || !hasLocationPermissionRef.current || AppState.currentState !== 'active') return;

      const now = Date.now();
      if (!force && now - lastProviderRecoveryAtRef.current < PROVIDER_RECOVERY_COOLDOWN_MS) return;

      lastProviderRecoveryAtRef.current = now;
      startLocationUpdates();

      // RNMapbox applies a displacement update by registering the native
      // DeviceLocationProvider observer again. Zero keeps every movement.
      locationManager.setMinDisplacement(0);

      if (remountPuck && isMountedRef.current) {
        setLocationPuckRevision((revision) => revision + 1);
      }
    },
    [startLocationUpdates],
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

          startLocationUpdates();
          recoverLocationProvider({ force: true });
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
          if (isMountedRef.current) setIsLocationPuckActive(false);
          return;
        }

        if (becameActive && hasLocationPermissionRef.current) {
          if (isMountedRef.current) setIsLocationPuckActive(true);
          recoverLocationProvider({ force: true, remountPuck: true });
          void cacheLastKnownLocation();
        }
      });

      const watchdogId = setInterval(() => {
        if (!isFocusedRef.current || !hasLocationPermissionRef.current || AppState.currentState !== 'active') return;

        const lastReceivedAt = latestSnapshotRef.current?.receivedAt ?? focusStartedAtRef.current;
        if (Date.now() - lastReceivedAt >= PROVIDER_STALE_AFTER_MS) {
          recoverLocationProvider();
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
      startLocationUpdates,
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

    const latestLocation = latestSnapshotRef.current?.location;
    if (latestLocation && isFreshLocation(latestLocation)) offer(latestLocation);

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
        setIsLocationPuckActive(false);
        return { error: 'permission' };
      }
      const enabled = await Promise.race([hasServicesEnabledAsync(), stopped]);
      if (didCancel) return cancelled;
      if (!enabled) return { error: 'services' };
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
        recoverLocationProvider({ force: true });
        void cacheLastKnownLocation();
        if (Platform.OS === 'android') void readSystemWalkingLocation(pending.offer);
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
    if (locatingRef.current) return false;
    locatingRef.current = true;
    const revision = ++locateRevisionRef.current;
    pendingRefinementRef.current = null;
    const isCurrent = () => locateRevisionRef.current === revision;

    try {
      let { status } = await getForegroundPermissionsAsync();
      if (!isCurrent()) return false;
      if (status !== 'granted') {
        // Android permission requests can pause/resume the Activity even when already granted.
        ({ status } = await requestPermission());
        if (!isCurrent()) return false;
      }
      hasLocationPermissionRef.current = status === 'granted';
      if (status !== 'granted') {
        Alert.alert(
          t('locationPermissionDenied', { defaultValue: '位置权限被拒绝' }),
          t('allowLocationAccessInSettingsToUseThisFeature', {
            defaultValue: '请在设置中允许访问位置信息以使用此功能。',
          }),
        );
        return false;
      }

      const servicesEnabled = await hasServicesEnabledAsync();
      if (!isCurrent()) return false;
      if (!servicesEnabled) {
        Alert.alert(
          t('locationServicesAreOff', { defaultValue: '定位服务未开启' }),
          t('turnOnLocationServicesAndTryAgain', { defaultValue: '请先开启手机定位服务后重试。' }),
        );
        return false;
      }

      // Keep button recovery separate from remounting the visible puck.
      if (isMountedRef.current) setIsLocationPuckActive(true);
      startLocationUpdates();

      const latestLocation = latestSnapshotRef.current?.location ?? null;
      if (isValidLocation(latestLocation)) {
        const moved = moveToLocation(latestLocation, resetOrientation);

        if (!isFreshLocation(latestLocation)) {
          // Move immediately to the last position, then silently repair the
          // provider and refine the camera on the next update.
          pendingRefinementRef.current = { until: Date.now() + CURRENT_LOCATION_TIMEOUT_MS, resetOrientation };
          recoverLocationProvider({ force: true });
        }
        return moved;
      }

      const cachedLocation = await locationManager.getLastKnownLocation();
      if (!isCurrent()) return false;
      if (isValidLocation(cachedLocation)) {
        handleLocationUpdate(cachedLocation);
        const moved = moveToLocation(cachedLocation, resetOrientation);

        if (!isFreshLocation(cachedLocation)) {
          pendingRefinementRef.current = { until: Date.now() + CURRENT_LOCATION_TIMEOUT_MS, resetOrientation };
          recoverLocationProvider({ force: true });
        }
        return moved;
      }

      if (isMountedRef.current) setIsLocating(true);
      recoverLocationProvider({ force: true });

      const pendingLocation = waitForFreshLocation();
      cancelLocationWaitRef.current = pendingLocation.cancel;
      try {
        const location = await pendingLocation.promise;
        return !!location && isCurrent() && moveToLocation(location, resetOrientation);
      } catch {
        if (isCurrent() && isFocusedRef.current) {
          Toast.show(
            t('unableToGetYourLocationPleaseTryAgainLater', { defaultValue: '暂时无法获取当前位置，请稍后重试' }),
          );
        }
        return false;
      } finally {
        pendingLocation.cancel();
        if (cancelLocationWaitRef.current === pendingLocation.cancel) cancelLocationWaitRef.current = null;
      }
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
        locatingRef.current = false;
        if (isMountedRef.current) setIsLocating(false);
      }
    }
  }, [handleLocationUpdate, moveToLocation, recoverLocationProvider, requestPermission, startLocationUpdates, t, waitForFreshLocation]);

  return {
    getWalkingOrigin,
    handleLocate,
    cancelPendingCameraMovement,
    isLocating,
    isLocationPuckActive,
    locationPuckRevision,
  };
}
