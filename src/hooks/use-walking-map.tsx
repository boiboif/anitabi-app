import WalkingGuidanceCard from '@/components/walking/walking-guidance';
import WalkingLayer from '@/components/walking/walking-layer';
import WalkingPreviewCard, { type WalkingPoint } from '@/components/walking/walking-preview';
import { useMapLocate } from '@/hooks/use-map-locate';
import { useWalkingGuidance, type WalkingGuidance } from '@/hooks/use-walking-guidance';
import { useWalkingPreview } from '@/hooks/use-walking-preview';
import { getPointTitle } from '@/lib/localized-data';
import type { MapCoordinate } from '@/utils/map-viewport';
import { distanceMeters } from '@/utils/plan-point-distances';
import {
  getWalkingCamera,
  getWalkingFollowCamera,
  getWalkingStartCamera,
  isWalkingPositionVisible,
  type WalkingCamera,
} from '@/utils/walking-camera';
import type { Camera } from '@rnmapbox/maps';
import { usePreventRemove, useRouter } from 'expo-router';
import { type RefObject, useEffect, useEffectEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, type LayoutChangeEvent } from 'react-native';
import type { EdgeInsets } from 'react-native-safe-area-context';

const SLOW_RECENTER_METERS = 20;

type Options = {
  cameraRef: RefObject<Camera | null>;
  isMapReady: boolean;
  insets: EdgeInsets;
  cardBottom: number;
  resolved: WalkingPoint | null;
  planId?: string;
  onCameraAnimationStart: Parameters<typeof useMapLocate>[1];
};

// Both screens own their browsing state. Walking takes over the same camera
// until the destination, page focus or current trip changes.
export function useWalkingMap({
  cameraRef,
  isMapReady,
  insets,
  cardBottom,
  resolved,
  planId,
  onCameraAnimationStart,
}: Options) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const [mapSize, setMapSize] = useState({ width: 0, height: 0 });
  const [previewLayout, setPreviewLayout] = useState<{ height: number; ready: boolean } | null>(null);
  const [guideView, setGuideView] = useState<'follow' | 'overview' | 'free'>('follow');
  const lastFollow = useRef<{
    route: WalkingGuidance['route'];
    status: WalkingGuidance['status'];
    camera: WalkingCamera;
    position: MapCoordinate;
    mapSize: typeof mapSize;
    top: number;
    bottom: number;
  } | null>(null);
  const [guideHeader, setGuideHeader] = useState(0);
  const [guideFooter, setGuideFooter] = useState(0);
  const language = i18n.resolvedLanguage ?? i18n.language;
  const { preview, request, close, focusStep } = useWalkingPreview({
    planId,
    pointKey: resolved ? JSON.stringify([resolved.bangumi.id, resolved.point.id]) : undefined,
    destination: resolved?.point.geo,
    language,
  });
  const { guidance, start, retry } = useWalkingGuidance(preview?.phase === 'ready' ? preview : null, language);

  // Home retains its existing permission behavior. On a plan only explicit
  // location actions may prompt. Live guidance owns the only GPS watch.
  const locate = useMapLocate(cameraRef, onCameraAnimationStart, planId === undefined, !!guidance);
  const { getWalkingOrigin } = locate;
  const previewTitle =
    preview && resolved ? getPointTitle(resolved.point, i18n.resolvedLanguage) || t('unnamedLocation') : '';
  const routeFooter = guidance ? guideFooter : previewLayout?.height;

  function endWalking() {
    if (!guidance || guidance.status === 'arrived') {
      close();
      return;
    }
    Alert.alert(t('walking.endTitle'), t(planId === undefined ? 'walking.homeEndMessage' : 'walking.endMessage'), [
      { text: t('walking.continue'), style: 'cancel' },
      { text: t('walking.endNavigation'), style: 'destructive', onPress: close },
    ]);
  }
  const disableWalkingGuard = usePreventRemove(!!preview, endWalking);

  function openArrivalCamera() {
    if (!resolved || guidance?.status !== 'arrived' || !close()) return;
    disableWalkingGuard();
    router.navigate({
      pathname: '/comparison-camera',
      params: { bangumiId: String(resolved.bangumi.id), pointId: resolved.point.id },
    });
  }

  function open(release?: Promise<void> | null) {
    if (preview || !resolved) return;
    setPreviewLayout(null);
    // A native heading-follow transition must finish before fitting the route.
    // Cancelling while it releases should not start a location request.
    void request(
      release
        ? async (signal) => {
            await release;
            if (signal.aborted) return { error: 'cancelled' };
            return getWalkingOrigin(signal);
          }
        : getWalkingOrigin,
    );
  }

  function startWalking() {
    lastFollow.current = null;
    setGuideView('follow');
    setGuideHeader(0);
    setGuideFooter(0);
    start();
  }

  // Refit an overview when the route or the space between cards changes.
  // A manually panned map should stay put, even after rerouting.
  const waitingForFirstFix = guideView === 'follow' && !guidance?.position;
  const overviewRoute =
    (guideView === 'overview' || waitingForFirstFix) && guidance?.status !== 'arrived' ? guidance?.route : undefined;
  // Fit a newly available approach even when Overview was pressed before the first fix.
  // Later fixes merely move the puck until the user requests another fit.
  const approachingStart = guidance?.status === 'approachingStart';
  const offRoutePosition = useEffectEvent(() =>
    guidance?.status === 'rerouting' || approachingStart ? guidance?.position : undefined,
  );
  useEffect(() => {
    if (!overviewRoute || preview?.phase !== 'ready' || !isMapReady || !guideHeader || !guideFooter) return;
    if (!mapSize.width || !mapSize.height) return;
    // Fit the full route instead of keeping a selected preview step under the new
    // header. Losing GPS later should leave the last followed view in place.
    if (waitingForFirstFix && lastFollow.current) return;
    cameraRef.current?.setCamera(
      getWalkingCamera(
        {
          route: overviewRoute,
          destination: preview.destination,
          origin: offRoutePosition() ?? overviewRoute.coordinates[0],
          stepIndex: null,
        },
        {
          ...mapSize,
          top: insets.top + guideHeader + 8,
          bottom: cardBottom + guideFooter,
          left: insets.left,
          right: insets.right,
        },
      ),
    );
  }, [
    cameraRef,
    overviewRoute,
    approachingStart,
    waitingForFirstFix,
    preview,
    isMapReady,
    mapSize,
    insets.top,
    insets.left,
    insets.right,
    guideHeader,
    guideFooter,
    cardBottom,
  ]);

  function measurePreview(height: number) {
    const ready = preview?.phase === 'ready';
    setPreviewLayout((current) =>
      current?.height === height && current.ready === ready ? current : { height, ready },
    );
  }

  function collapseFocusedStep() {
    // Keep the scale bar in place, but wait for the shorter card before fitting the overview.
    setPreviewLayout((current) => current && { ...current, ready: false });
    focusStep(null);
  }

  useEffect(() => {
    if (!guidance) lastFollow.current = null;
    const camera = cameraRef.current;
    if (!camera || !isMapReady || !preview) return;
    if (preview.phase !== 'ready' || !mapSize.width || !mapSize.height) return;
    if (guidance) {
      const arrived = guidance.status === 'arrived';
      const center = arrived ? preview.destination : guidance.position;
      const previous = lastFollow.current;
      if (!center) {
        // Hold the last view while suspended, then re-anchor on the first fresh fix.
        if (previous) previous.status = guidance.status;
        return;
      }
      if (!guideFooter || (!arrived && (guideView !== 'follow' || !guideHeader))) return;
      const top = insets.top + guideHeader + 8;
      const bottom = cardBottom + guideFooter;
      // Ignore stationary drift without blocking layout changes, new routes or explicit Resume.
      if (
        guidance.stationary &&
        previous?.route === guidance.route &&
        previous.status === guidance.status &&
        previous.mapSize === mapSize &&
        previous.top === top &&
        previous.bottom === bottom
      ) {
        // During approach the camera frames both the walker and the road start.
        // Accumulate movement from the walker's position at the last fit.
        const [lng, lat] = previous.position;
        if (distanceMeters(lat, lng, center[1], center[0]) < SLOW_RECENTER_METERS) return;
      }
      const viewport = {
        ...mapSize,
        top,
        bottom,
        left: insets.left,
        right: insets.right,
      };
      let target: WalkingCamera;
      if (previous && guidance.status === 'rerouting') {
        if (isWalkingPositionVisible(previous.camera, center, viewport)) return;
        target = { ...previous.camera, centerCoordinate: center };
      } else if (guidance.status === 'approachingStart') {
        target = getWalkingStartCamera(center, guidance.route.coordinates[0], viewport);
      } else {
        target = getWalkingFollowCamera(center, guidance.progress?.bearing ?? 0, viewport, arrived);
      }
      lastFollow.current = { route: guidance.route, status: guidance.status, camera: target, position: center, mapSize, top, bottom };
      camera.setCamera(target);
      return;
    }
    if (!previewLayout?.ready) return;
    camera.setCamera(
      getWalkingCamera(preview, {
        ...mapSize,
        top: insets.top,
        left: insets.left,
        right: insets.right,
        bottom: cardBottom + previewLayout.height,
      }),
    );
  }, [
    cameraRef,
    cardBottom,
    guideView,
    guidance,
    guideFooter,
    guideHeader,
    insets.left,
    insets.right,
    insets.top,
    isMapReady,
    mapSize,
    preview,
    previewLayout,
  ]);

  function onLayout({
    nativeEvent: {
      layout: { width, height },
    },
  }: LayoutChangeEvent) {
    setMapSize((current) => (current.width === width && current.height === height ? current : { width, height }));
  }

  const card =
    preview &&
    resolved &&
    (guidance ? (
      <WalkingGuidanceCard
        guidance={guidance}
        resolved={resolved}
        title={previewTitle}
        insets={insets}
        bottom={cardBottom}
        following={guideView === 'follow'}
        onOverview={() => setGuideView('overview')}
        onResume={() => {
          lastFollow.current = null;
          setGuideView('follow');
        }}
        onRetry={retry}
        onEnd={endWalking}
        onClose={close}
        onCamera={openArrivalCamera}
        onHeightChange={setGuideFooter}
        onTopHeightChange={setGuideHeader}
      />
    ) : (
      <WalkingPreviewCard
        resolved={resolved}
        title={previewTitle}
        preview={preview}
        insets={insets}
        bottom={cardBottom}
        onClose={close}
        onRetry={() => request(getWalkingOrigin)}
        onStart={startWalking}
        onStep={focusStep}
        onCollapseFocusedStep={collapseFocusedStep}
        onHeightChange={measurePreview}
      />
    ));

  return {
    preview,
    guidance,
    open,
    close,
    endWalking,
    locate,
    card,
    mapSize,
    onLayout,
    onGestureStart() {
      if (guidance) setGuideView('free');
    },
    layer: preview ? <WalkingLayer preview={preview} title={previewTitle} guidance={guidance} /> : undefined,
    headerHeight: guidance && guideHeader ? guideHeader + 8 : 0,
    footerHeight: routeFooter,
  };
}
