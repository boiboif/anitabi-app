import type { WalkingOriginResult } from '@/hooks/use-map-locate';
import { isValidGeo } from '@/lib/pilgrimage-navigation';
import {
  getWalkingRoute,
  WalkingRouteError,
  type WalkingRoute,
  type WalkingRouteErrorCode,
} from '@/services/walking-directions';
import type { MapCoordinate } from '@/utils/map-viewport';
import { useIsFocused, usePreventRemove } from 'expo-router';
import { useLayoutEffect, useRef, useState } from 'react';

type OriginError = Extract<WalkingOriginResult, { error: string }>['error'];
export type PreviewError = Exclude<WalkingRouteErrorCode | OriginError, 'cancelled'>;

export type PreviewRoute = {
  route: WalkingRoute;
  origin: MapCoordinate;
  destination: MapCoordinate;
  stepIndex: number | null;
};

export type WalkingPreview =
  { phase: 'loading' } | { phase: 'error'; error: PreviewError } | ({ phase: 'ready' } & PreviewRoute);

type Options = {
  planId: string;
  pointKey?: string;
  destination?: readonly [number, number];
  language: string;
  getWalkingOrigin: (signal: AbortSignal) => Promise<WalkingOriginResult>;
};

export function useWalkingPreview({ planId, pointKey, destination, language, getWalkingOrigin }: Options) {
  const focused = useIsFocused();
  const key = focused && pointKey ? JSON.stringify([planId, pointKey, destination, language]) : null;
  const [session, setSession] = useState<({ key: string } & WalkingPreview) | null>(null);
  const pending = useRef<AbortController | null>(null);
  // A point can keep its ID while a map-data refresh changes its coordinates.
  if (session && session.key !== key) setSession(null);
  const preview = session?.key === key ? session : null;

  useLayoutEffect(() => {
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [key]);

  function close() {
    pending.current?.abort();
    pending.current = null;
    setSession(null);
  }

  usePreventRemove(!!preview, close);

  async function request() {
    if (!key || pending.current) return;
    if (!isValidGeo(destination, 'point')) {
      setSession({ key, phase: 'error', error: 'invalidCoordinates' });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setSession({ key, phase: 'loading' });
    try {
      const fix = await getWalkingOrigin(signal);
      if (signal.aborted) return;
      if ('error' in fix) {
        setSession(fix.error === 'cancelled' ? null : { key, phase: 'error', error: fix.error });
        return;
      }
      const { origin } = fix;
      if (!isValidGeo(origin, 'point')) {
        // A placeholder fix must not disable external navigation to a valid destination.
        setSession({ key, phase: 'error', error: 'unavailable' });
        return;
      }
      const route = await getWalkingRoute({ origin, destination, language, signal });
      if (signal.aborted) return;
      setSession({
        key,
        phase: 'ready',
        route,
        origin: [origin[1], origin[0]],
        destination: [destination[1], destination[0]],
        stepIndex: null,
      });
    } catch (error) {
      if (signal.aborted) return;
      const code = error instanceof WalkingRouteError ? error.code : 'service';
      setSession(code === 'cancelled' ? null : { key, phase: 'error', error: code });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  function focusStep(stepIndex: number | null) {
    // Requesting the overview again after panning must also refit the camera.
    setSession((current) => (current?.phase === 'ready' ? { ...current, stepIndex } : current));
  }

  return { preview, request, close, focusStep };
}
