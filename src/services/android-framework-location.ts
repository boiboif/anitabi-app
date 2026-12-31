import { isValidGeo } from '@/lib/pilgrimage-navigation';
import type { LocationObject } from 'expo-location';
import type { Position, PositionWatchHandle } from 'expo-location/next';
import { Platform } from 'react-native';

const NETWORK_INTERVAL_SECONDS = 1;
const PREFER_PRECISE_MS = 5_000;
const NETWORK_REFRESH_MS = 6000;

/** The caller owns foreground permission, freshness requirements and the end of the watch. */
export function startAndroidFrameworkLocation(onFix: (fix: LocationObject) => void, onError?: () => void): () => void {
  const handles = new Set<PositionWatchHandle>();
  let stopped = false;
  let latest: Position | undefined;
  let lastLiveSource: 'network' | 'high' | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let networkHandle: PositionWatchHandle | undefined;

  function stop() {
    stopped = true;
    clearTimeout(refreshTimer);
    for (const handle of handles) handle.dispose();
    handles.clear();
  }

  function failIfUnavailable() {
    if (stopped || handles.size) return;
    stop();
    onError?.();
  }

  // On some phones a stationary network watch only delivers its first fix.
  // Android getCurrentLocation can return that same timestamp for 30s. Renew
  // only the network request after silence, leaving satellite acquisition alone.
  function scheduleNetworkRefresh() {
    clearTimeout(refreshTimer);
    if (stopped || !networkHandle) return;
    refreshTimer = setTimeout(() => {
      if (stopped || !networkHandle) return;
      const handle = networkHandle;
      try {
        if (handle.restart()) return scheduleNetworkRefresh();
      } catch {
        // Missing permission can throw instead of returning false.
      }
      networkHandle = undefined;
      if (handles.delete(handle)) handle.dispose();
      failIfUnavailable();
    }, NETWORK_REFRESH_MS);
  }

  function receive(position: Position, source?: 'network' | 'high') {
    if (stopped) return;
    const { coordinates, timestamp, horizontalAccuracy, altitude, verticalAccuracy, heading, speed, mocked } = position;
    const accuracy =
      horizontalAccuracy != null && Number.isFinite(horizontalAccuracy) && horizontalAccuracy > 0
        ? horizontalAccuracy
        : null;
    if (
      !isValidGeo([coordinates.latitude, coordinates.longitude], 'point') ||
      !Number.isFinite(timestamp) ||
      timestamp > Date.now() ||
      (latest && timestamp < latest.timestamp) ||
      (timestamp === latest?.timestamp && (accuracy == null || accuracy >= (latest.horizontalAccuracy ?? Infinity)))
    )
      return;
    // The requested profile does not guarantee accuracy. Keep a recent
    // precise live fix over a worse reading from the other provider.
    if (
      lastLiveSource &&
      lastLiveSource !== source &&
      latest?.horizontalAccuracy != null &&
      timestamp - latest.timestamp < PREFER_PRECISE_MS &&
      (accuracy == null || accuracy > latest.horizontalAccuracy)
    )
      return;
    latest = { ...position, horizontalAccuracy: accuracy };
    lastLiveSource = source;
    // A poor fused stream should not suppress a fresh network request.
    if (source === 'network' || (source === 'high' && accuracy != null && accuracy <= 30)) scheduleNetworkRefresh();
    onFix({
      timestamp,
      mocked,
      coords: { ...coordinates, accuracy, altitude, altitudeAccuracy: verticalAccuracy, heading, speed },
    });
  }

  async function start() {
    // Load lazily so a client without LocationModuleNext keeps its existing provider.
    const { Location, LocationProvider, LocationProfile, PositionWatchHandle } = await import('expo-location/next');
    if (stopped) return;
    // The legacy expo-location module and Mapbox can both delegate to a stalled
    // Google service. Reserve the separate next module for Android LocationManager.
    Location.setLocationProvider(LocationProvider.Android());

    for (const profile of [LocationProfile.OTHER_NAVIGATION, LocationProfile.LOW_POWER]) {
      const network = profile === LocationProfile.LOW_POWER;
      let handle: PositionWatchHandle | undefined;
      const remove = () => {
        if (network) {
          networkHandle = undefined;
          clearTimeout(refreshTimer);
        }
        if (handle && handles.delete(handle)) handle.dispose();
      };
      try {
        handle = new PositionWatchHandle(profile);
        handles.add(handle);
        // LOW_POWER selects NETWORK_PROVIDER even when a silent system fused
        // provider exists. Override its 60s interval before attaching a listener.
        if (network) {
          handle.withInterval(NETWORK_INTERVAL_SECONDS).restart();
          networkHandle = handle;
        }
        handle.addListener(
          (position) => receive(position, network ? 'network' : 'high'),
          () => {
            remove();
            // A setup error can be delivered before both listeners are attached.
            queueMicrotask(failIfUnavailable);
          },
        );
      } catch {
        remove();
      }
    }

    if (!handles.size) return failIfUnavailable();
    scheduleNetworkRefresh();
    const cached = await Location.getPosition({ timeout: 0 });
    if (cached && !latest) receive(cached);
  }

  // A missing module or lost permission may reject startup. A failed cache
  // lookup alone should never interrupt either of the foreground watches.
  if (Platform.OS === 'android') void start().catch(failIfUnavailable);
  return stop;
}
