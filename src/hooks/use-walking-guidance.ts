import type { PreviewError, PreviewRoute } from '@/hooks/use-walking-preview';
import { getWalkingRoute, WalkingRouteError, type WalkingRoute } from '@/services/walking-directions';
import { watchWalkingLocation } from '@/services/walking-location';
import { distanceMeters } from '@/utils/plan-point-distances';
import type { MapCoordinate } from '@/utils/map-viewport';
import {
  distanceToWalkingStart,
  matchWalkingProgress,
  resetWalkingContinuity,
  type WalkingFix,
  type WalkingProgress,
} from '@/utils/walking-progress';
import { useLayoutEffect, useRef, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

export type WalkingGuidance = {
  status: 'locating' | 'approachingStart' | 'active' | 'weak' | 'rerouting' | 'error' | 'arrived';
  route: WalkingRoute;
  progress?: WalkingProgress;
  position?: MapCoordinate;
  stationary?: boolean;
  distanceToStart?: number;
  error?: PreviewError | 'offRoute';
};

// A road may start far from the entrance to a station or park. Don't repeatedly
// buy the same route while the user is still at the last rerouting origin.
const REROUTE_INTERVAL_MS = 30_000;
const REROUTE_DISPLACEMENT_M = 25;

function guide(preview: PreviewRoute, language: string, publish: (state: WalkingGuidance) => void) {
  const { destination } = preview;
  let route = preview.route;
  let progress: WalkingProgress | undefined;
  let latest: WalkingFix | undefined;
  let routeOrigin = preview.origin;
  let nextAutomaticAttempt = 0;
  let pending: AbortController | undefined;
  let unsubscribe: (() => void) | undefined;
  let revision = 0;
  let foreground = AppState.currentState === 'active';
  let arrived = false;
  let failed: 'route' | 'location' | undefined;
  let retryRoute = false;

  function pause() {
    revision++;
    unsubscribe?.();
    unsubscribe = undefined;
    pending?.abort();
    pending = undefined;
    retryRoute = false;
    latest = undefined;
    progress = resetWalkingContinuity(progress);
  }

  function fail(kind: 'route' | 'location', error: NonNullable<WalkingGuidance['error']>) {
    failed = kind;
    pause();
    publish({ status: 'error', route, error });
  }

  async function reroute(fix: WalkingFix) {
    const controller = new AbortController();
    pending = controller;
    publish({ status: 'rerouting', route, position: fix.coordinate });
    try {
      // A request may already have reached Directions before backgrounding
      // aborts it. Time the cooldown from dispatch, not from the GPS sample.
      nextAutomaticAttempt = Date.now() + REROUTE_INTERVAL_MS;
      const replacement = await getWalkingRoute({
        origin: [fix.coordinate[1], fix.coordinate[0]],
        destination: [destination[1], destination[0]],
        language,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      pending = undefined;
      routeOrigin = fix.coordinate;
      route = replacement;
      progress = undefined;
      // The walker can move while the request is in flight.
      if (latest) update(latest);
      else publish({ status: 'weak', route });
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = error instanceof WalkingRouteError ? error.code : 'service';
      fail('route', code === 'cancelled' ? 'service' : code);
    }
  }

  function update(fix: WalkingFix) {
    latest = fix;
    if (pending) {
      publish({ status: 'rerouting', route, position: fix.coordinate });
      return;
    }

    const match = matchWalkingProgress(route, destination, fix, progress);
    // The walker can reach the actual point without ever joining a path outside
    // a park. Only the normal arrival checks may take precedence over the start.
    if (!progress && !match.nearDestination && !match.weakAtDestination) {
      const distanceToStart = distanceToWalkingStart(route, routeOrigin, fix);
      if (distanceToStart !== undefined) {
        publish({
          status: 'approachingStart',
          route,
          position: fix.coordinate,
          distanceToStart,
          stationary: fix.stationary,
        });
        return;
      }
    }

    const wasOffRoute = progress?.offRoute;
    progress = match;
    if (progress.arrived) {
      arrived = true;
      publish({ status: 'arrived', route, progress, position: fix.coordinate });
      pause();
      return;
    }
    if (progress.offRoute || (retryRoute && progress.offCount)) {
      const [lng, lat] = fix.coordinate;
      const blocked =
        Date.now() < nextAutomaticAttempt ||
        distanceMeters(lat, lng, routeOrigin[1], routeOrigin[0]) < REROUTE_DISPLACEMENT_M;
      if (blocked && !retryRoute) {
        // Keep listening. The next fresh fix can rejoin the route for free,
        // or restart routing once the cooldown expires and deviation persists.
        if (!wasOffRoute) publish({ status: 'error', route, error: 'offRoute' });
        return;
      }
      retryRoute = false;
      void reroute(fix);
    } else if (progress.uncertain) {
      publish({ status: 'locating', route });
    } else if (progress.weakAtDestination) {
      retryRoute = false;
      publish({ status: 'weak', route });
    } else {
      retryRoute = false;
      const position = progress.approachingDestination ? fix.coordinate : progress.coordinate;
      publish({ status: 'active', route, progress, position, stationary: fix.stationary });
    }
  }

  function listen() {
    if (!foreground || arrived || failed || unsubscribe) return;
    const current = ++revision;
    const stop = watchWalkingLocation({
      onFix: (fix) => {
        if (current === revision) update(fix);
      },
      onWeak: () => {
        if (current !== revision) return;
        latest = undefined;
        progress = resetWalkingContinuity(progress);
        publish({ status: 'weak', route });
      },
      onError: (error) => {
        if (current === revision) fail('location', error);
      },
    });
    if (current === revision) unsubscribe = stop;
    else stop();
  }

  const appState = AppState.addEventListener('change', (state: AppStateStatus) => {
    if (arrived || foreground === (state === 'active')) return;
    foreground = state === 'active';
    if (!foreground) {
      pause();
      if (!failed) publish({ status: 'locating', route });
    } else {
      // Returning from system settings can restore the location permission.
      if (failed === 'location') {
        failed = undefined;
        publish({ status: 'locating', route });
      }
      listen();
    }
  });
  listen();
  return {
    retry() {
      // A confirmed deviation can offer Retry while still watching during cooldown.
      if (!foreground || pending || retryRoute || (!failed && !progress?.offRoute)) return;
      retryRoute = failed !== 'location';
      failed = undefined;
      publish({ status: 'locating', route });
      // Check a fresh position first. The user may already be back on the route.
      listen();
    },
    dispose() {
      foreground = false;
      appState.remove();
      pause();
    },
  };
}

export function useWalkingGuidance(preview: PreviewRoute | null, language: string) {
  const [session, setSession] = useState<{ preview: PreviewRoute; state: WalkingGuidance } | null>(null);
  const controller = useRef<ReturnType<typeof guide> | null>(null);
  // The preview is invalidated on blur, changes to the station, or a new request.
  const active = session?.preview === preview ? preview : null;
  if (session && !active) setSession(null);

  useLayoutEffect(() => {
    if (!active) return;
    const trip = guide(active, language, (state) => {
      setSession((current) => (current?.preview === active ? { preview: active, state } : current));
    });
    controller.current = trip;
    return () => {
      controller.current = null;
      trip.dispose();
    };
  }, [active, language]);

  function start() {
    if (!preview) return;
    setSession((current) => current ?? { preview, state: { status: 'locating', route: preview.route } });
  }

  return {
    guidance: active ? session?.state : undefined,
    start,
    retry: () => controller.current?.retry(),
  };
}
