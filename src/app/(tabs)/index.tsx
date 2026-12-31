import { useAppTabBarInset } from '@/components/app-tab-bar-inset';
import { ArrowLeft, Dices } from '@/components/icons';
import BangumiDetailSheet from '@/components/map/bangumi-detail-sheet';
import Building3DSwitch from '@/components/map/building-3d-switch';
import LayerSwitch from '@/components/map/layer-switch';
import LoadingBadge from '@/components/map/loading-badge';
import LocateButton from '@/components/map/locate-button';
import MapContainer from '@/components/map/map-container';
import MapControlSurface from '@/components/map/map-control-surface';
import MapTopBangumiIcons from '@/components/map/map-top-bangumi-icons';
import MapViewportPhotos from '@/components/map/map-viewport-photos';
import PointImageMarkerSwitch from '@/components/map/point-image-marker-switch';
import SearchBox from '@/components/ui/search-box';
import { StrictButton as Button } from '@/components/ui/strict-button';
import { useHomeMapLocate } from '@/hooks/use-home-map-locate';
import { useHomeWalkingMode } from '@/hooks/use-home-walking-mode';
import { useThemedMapStyle } from '@/hooks/use-themed-map-style';
import { useWalkingMap } from '@/hooks/use-walking-map';
import {
  FILTER_MODE_MAP_ICON_ZOOM_THRESHOLD_SHOW_IMAGE,
  MAP_3D_PITCH,
  MAP_COMPASS_TOP_OFFSET,
  MAP_CONTROL_HIT_SLOP,
  MAP_CONTROL_ICON_SIZE,
  MAP_TOP_CONTROLS_TOP_OFFSET,
} from '@/lib/constants';
import { getBangumiOverviewBounds, getPointFlyToZoom } from '@/lib/map-camera';
import { ICON_BUTTON_ICON_SIZE } from '@/lib/ui-sizes';
import type { Bangumi, Point } from '@/services/types';
import { useMapBangumiFilter } from '@/store/use-map-bangumi-filter';
import { useMapBrowse, type MapPointReference } from '@/store/use-map-browse';
import { useMapData } from '@/store/use-map-data';
import type { MapViewportState } from '@/utils/map-viewport';
import type { ViewportImagePoint } from '@/utils/map-viewport-points';
import type { Camera, CameraStop } from '@rnmapbox/maps';
import { useIsFocused, useNavigation, useRouter } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Platform, Pressable, StyleSheet, type LayoutRectangle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { View, YStack } from 'tamagui';

type CameraState = MapViewportState;

type BrowseView = { center: [number, number]; zoom: number; heading: number; pitch: number };
type CameraTarget = Pick<CameraStop, 'heading' | 'pitch'> & {
  centerCoordinate?: BrowseView['center'];
  zoomLevel?: number;
};
const BROWSE_PADDING = { paddingTop: 0, paddingLeft: 0, paddingRight: 0, paddingBottom: 0 };
const PHOTO_FLY_DURATION_MS = 1000;
const RESTORE_VIEW_DURATION_MS = 400;

function pointCameraTarget(point: Point): CameraTarget {
  return { centerCoordinate: [point.geo[1], point.geo[0]], zoomLevel: getPointFlyToZoom(point.density) };
}

function buildRandomPointCandidates(bangumis: Bangumi[]): MapPointReference[] {
  return bangumis.flatMap((bangumi) =>
    bangumi.points
      .filter((point) => point.geo[0] !== 0 || point.geo[1] !== 0)
      .map((point) => ({ bangumiId: bangumi.id, pointId: point.id })),
  );
}

function RandomPointButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      hitSlop={MAP_CONTROL_HIT_SLOP}
      style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
      onPress={onPress}
    >
      <MapControlSurface>
        <Dices size={MAP_CONTROL_ICON_SIZE} color="color-11" />
      </MapControlSurface>
    </Pressable>
  );
}

export default function HomeScreen() {
  const { t } = useTranslation();
  const cameraRef = useRef<Camera>(null);
  const cameraAnimationEndRef = useRef(0);
  const cameraTargetRef = useRef<CameraTarget | undefined>(undefined);
  const markCameraAnimationStart = useCallback((duration: number, target?: CameraTarget) => {
    cameraAnimationEndRef.current = Date.now() + duration;
    cameraTargetRef.current = target;
  }, []);
  const clearCameraAnimation = useCallback(() => {
    cameraAnimationEndRef.current = 0;
    cameraTargetRef.current = undefined;
  }, []);
  const currentView = useRef<BrowseView | null>(null);
  const beforeWalking = useRef<{ selection: MapPointReference; view: BrowseView } | null>(null);
  const [isCameraReady, setIsCameraReady] = useState(false);
  const insets = useSafeAreaInsets();
  const data = useMapData((state) => state.data);
  const isPartial = useMapData((state) => state.isPartial);
  const progress = useMapData((state) => state.progress);
  const initializeMapData = useMapData((state) => state.initialize);
  const router = useRouter();
  const isRouteFocused = useIsFocused();
  const navigation = useNavigation();
  const [cameraState, setCameraState] = useState<CameraState>({
    zoom: 4.6,
    bounds: null,
  });
  const [show3DBuildings, setShow3DBuildings] = useState(false);
  const bangumis = useMemo(() => data?.data.bangumis ?? [], [data]);
  const selectedPoint = useMapBrowse((state) => state.selectedMapPoint);
  const work = selectedPoint && bangumis.find((item) => item.id === selectedPoint.bangumiId);
  const point = work?.points.find((item) => item.id === selectedPoint?.pointId);
  // NativeTabs already reserves the Android system inset while its bar is hidden.
  const cardBottom = 24 + (Platform.OS === 'android' ? 0 : insets.bottom);
  const walking = useWalkingMap({
    cameraRef,
    isMapReady: isCameraReady,
    insets,
    cardBottom,
    resolved: work && point ? { bangumi: work, point } : null,
    onCameraAnimationStart: markCameraAnimationStart,
  });
  const { preview, guidance, endWalking } = walking;
  useHomeWalkingMode(!!preview, endWalking);
  const { handleLocate, cancelPendingCameraMovement, isLocating, isLocationPuckActive, locationPuckRevision } = walking.locate;
  const {
    locationViewportRef,
    locateButtonMode,
    handleLocatePress,
    stopLocationTracking,
    handleFollowInterrupted,
  } = useHomeMapLocate({
    handleLocate,
    hasFreshLocation: walking.locate.hasFreshLocation,
    cancelPendingCameraMovement,
    isLocationPuckActive,
    setShow3DBuildings,
  });
  const [showPointImageMarkers, setShowPointImageMarkers] = useState(true);
  const nextVisibilityRequestId = useRef(0);
  const [visibilityRequest, setVisibilityRequest] = useState<{ id: number; bangumiId: number; pointId: string; interruptCamera?: boolean; cameraAnimationEndTime?: number } | null>(null);
  const [searchContainerLayout, setSearchContainerLayout] = useState<LayoutRectangle | null>(null);
  const [upperControls, setUpperControls] = useState<LayoutRectangle | null>(null);
  const [lowerControls, setLowerControls] = useState<LayoutRectangle | null>(null);
  const [photosLayout, setPhotosLayout] = useState<LayoutRectangle | null>();
  const openedBangumiDetailsId = useMapBrowse((state) => state.openedBangumiDetailsId);
  const tabBarInset = useAppTabBarInset();
  const { mapSize } = walking;
  const visibilityObstacles = useMemo(() => {
    const obstacles: LayoutRectangle[] = [];
    if (searchContainerLayout) {
      // The status bar, search field and work filters occupy the same top strip.
      obstacles.push({ ...searchContainerLayout, y: 0, height: searchContainerLayout.y + searchContainerLayout.height });
    }
    if (upperControls) {
      const y = insets.top + MAP_COMPASS_TOP_OFFSET;
      obstacles.push({ ...upperControls, y, height: upperControls.y + upperControls.height - y });
    }
    if (lowerControls && openedBangumiDetailsId === null) obstacles.push(lowerControls);
    if (photosLayout) obstacles.push(photosLayout);
    if (tabBarInset) {
      obstacles.push({ x: 0, y: mapSize.height - tabBarInset, width: mapSize.width, height: tabBarInset });
    }
    return obstacles;
  }, [searchContainerLayout, upperControls, lowerControls, openedBangumiDetailsId, insets.top, photosLayout, tabBarInset, mapSize]);
  const setCameraRef = useCallback((camera: Camera | null) => {
    cameraRef.current = camera;
    if (!camera) clearCameraAnimation();
    setIsCameraReady(camera !== null);
  }, [clearCameraAnimation]);
  const handleCameraChange = useCallback((nextCameraState: CameraState) => {
    setCameraState(nextCameraState);
  }, []);
  const randomPointCandidatesRef = useRef<{ bangumis: Bangumi[]; candidates: MapPointReference[] } | null>(null);
  const mapCameraRequest = useMapBrowse((state) => state.mapCameraRequest);
  const focusPointFromMapControl = useMapBrowse((state) => state.focusPointFromMapControl);
  const completeMapCameraRequest = useMapBrowse((state) => state.completeMapCameraRequest);
  const clearMapBangumiFilter = useMapBangumiFilter((state) => state.clear);
  useEffect(() => {
    if (isRouteFocused) return;
    clearCameraAnimation();
    stopLocationTracking();
  }, [clearCameraAnimation, isRouteFocused, stopLocationTracking]);
  useEffect(() => {
    if (bangumis.length === 0) return;
    const buildWhenIdle = () => {
      if (randomPointCandidatesRef.current?.bangumis !== bangumis) {
        randomPointCandidatesRef.current = { bangumis, candidates: buildRandomPointCandidates(bangumis) };
      }
    };
    if (typeof requestIdleCallback === 'function') {
      const id = requestIdleCallback(buildWhenIdle, { timeout: 2_000 });
      return () => {
        if (typeof cancelIdleCallback === 'function') cancelIdleCallback(id);
      };
    }
    const id = setTimeout(buildWhenIdle, 500);
    return () => clearTimeout(id);
  }, [bangumis]);

  const selectedBangumi = useMemo(
    () => bangumis?.find((bangumi) => bangumi.id === openedBangumiDetailsId) ?? null,
    [bangumis, openedBangumiDetailsId],
  );

  function openWalkingPreview() {
    if (!selectedPoint || beforeWalking.current || !navigation.isFocused()) return;
    if (useMapBrowse.getState().selectedMapPoint !== selectedPoint) return;
    nextVisibilityRequestId.current++;
    setVisibilityRequest(null);
    const release = stopLocationTracking();
    cancelPendingCameraMovement();
    walking.open(release);
  }

  useLayoutEffect(() => {
    // Location can cancel before React commits the first loading frame. Only
    // take ownership of the browse camera if a preview actually appeared.
    if (!preview || beforeWalking.current || !point || !selectedPoint) return;
    const browse = useMapBrowse.getState();
    if (browse.selectedMapPoint !== selectedPoint) return;
    const view = currentView.current;
    // Use the end of a flight, popup adjustment or tilt. Each animation only
    // overrides the camera properties that it actually changes.
    const target = Date.now() < cameraAnimationEndRef.current ? cameraTargetRef.current : undefined;
    const pendingPoint = browse.mapCameraRequest?.kind === 'point' || !view;
    beforeWalking.current = {
      selection: selectedPoint,
      view: {
        center: pendingPoint ? [point.geo[1], point.geo[0]] : target?.centerCoordinate ?? view.center,
        zoom: pendingPoint ? getPointFlyToZoom(point.density) : target?.zoomLevel ?? view.zoom,
        heading: target?.heading ?? view?.heading ?? 0,
        pitch: target?.pitch ?? view?.pitch ?? (show3DBuildings ? MAP_3D_PITCH : 0),
      },
    };
    if (browse.mapCameraRequest) completeMapCameraRequest(browse.mapCameraRequest.id);
    clearCameraAnimation();
  }, [clearCameraAnimation, completeMapCameraRequest, point, preview, selectedPoint, show3DBuildings]);

  useLayoutEffect(() => {
    const saved = beforeWalking.current;
    const camera = cameraRef.current;
    if (!saved || preview || !isRouteFocused || !isCameraReady || !camera || !navigation.isFocused()) return;
    beforeWalking.current = null;
    const browse = useMapBrowse.getState();
    if (browse.mapCameraRequest) return;
    if (browse.selectedMapPoint !== saved.selection) {
      camera.setCamera({ padding: BROWSE_PADDING, animationDuration: 0 });
      return;
    }
    const { center, zoom, heading, pitch } = saved.view;
    currentView.current = saved.view;
    const target = { centerCoordinate: center, zoomLevel: zoom, heading, pitch };
    // Android can draw a zero-duration reset while the last delivered camera
    // events still describe the walk. Use the plan map's animated return so
    // viewport-dependent controls and photos receive the final browse zoom.
    markCameraAnimationStart(RESTORE_VIEW_DURATION_MS, target);
    camera.setCamera({
      ...target,
      padding: BROWSE_PADDING,
      animationMode: 'easeTo',
      animationDuration: RESTORE_VIEW_DURATION_MS,
    });
  }, [isCameraReady, isRouteFocused, markCameraAnimationStart, navigation, preview]);

  useEffect(() => {
    if (
      preview ||
      !mapCameraRequest ||
      !data ||
      !isRouteFocused ||
      !navigation.isFocused() ||
      useMapBrowse.getState().mapCameraRequest?.id !== mapCameraRequest.id
    )
      return;
    const request = mapCameraRequest;
    const bangumi = bangumis.find((item) => item.id === request.bangumiId);
    if (!bangumi) {
      // A not-yet-downloaded work may become available when the missing shard arrives.
      if (isPartial) return;
      completeMapCameraRequest(request.id);
      return;
    }
    const camera = cameraRef.current;
    if (!isCameraReady || !camera) return;
    const release = stopLocationTracking();
    const moveCamera = () => {
      if (release && (
        !navigation.isFocused() || cameraRef.current !== camera ||
        useMapBrowse.getState().mapCameraRequest?.id !== request.id
      )) return;

      if (request.kind === 'bangumi-overview') {
        const bounds = getBangumiOverviewBounds(bangumi.points);
        if (bounds) {
          markCameraAnimationStart(500);
          if (bounds.ne[0] === bounds.sw[0] && bounds.ne[1] === bounds.sw[1]) {
            camera.setCamera({
              centerCoordinate: bounds.ne,
              padding: BROWSE_PADDING,
              zoomLevel: 14,
              animationMode: 'flyTo',
              animationDuration: 500,
            });
          } else {
            camera.fitBounds(bounds.ne, bounds.sw, [60, 60, 60, 60], 500);
          }
        }
      } else {
        const point = bangumi.points.find((item) => item.id === request.pointId);
        if (point) {
          const target = pointCameraTarget(point);
          markCameraAnimationStart(1500, target);
          camera.setCamera({
            ...target,
            padding: BROWSE_PADDING,
            animationMode: 'flyTo',
            animationDuration: 1500,
          });
        }
      }
      completeMapCameraRequest(request.id);
    };
    if (release) void release.then(moveCamera);
    else moveCamera();
  }, [
    bangumis,
    completeMapCameraRequest,
    data,
    isCameraReady,
    isPartial,
    isRouteFocused,
    markCameraAnimationStart,
    mapCameraRequest,
    navigation,
    preview,
    stopLocationTracking,
  ]);

  const handleRandomPoint = useCallback(() => {
    let cached = randomPointCandidatesRef.current;
    if (cached?.bangumis !== bangumis) {
      cached = { bangumis, candidates: buildRandomPointCandidates(bangumis) };
      randomPointCandidatesRef.current = cached;
    }
    const randomPointCandidates = cached.candidates;
    if (randomPointCandidates.length === 0) {
      Alert.alert(
        t('noLocationsYet', { defaultValue: '暂无巡礼点' }),
        t('tryAgainAfterTheMapDataFinishesLoading', { defaultValue: '地图数据加载完成后再试。' }),
      );
      return;
    }

    const randomIndex = Math.floor(Math.random() * randomPointCandidates.length);
    clearMapBangumiFilter();
    focusPointFromMapControl(randomPointCandidates[randomIndex]);
  }, [bangumis, clearMapBangumiFilter, focusPointFromMapControl, t]);

  const [styleIndex, setStyleIndex] = useThemedMapStyle();
  const handleStyleChange = async (nextStyleIndex: number) => {
    const requestId = nextVisibilityRequestId.current;
    const release = stopLocationTracking();
    if (release) await release;
    if (!navigation.isFocused() || requestId !== nextVisibilityRequestId.current) return;
    setStyleIndex(nextStyleIndex);
  };
  const handleCameraGestureStart = () => {
    if (preview) {
      walking.onGestureStart();
      return;
    }
    nextVisibilityRequestId.current++;
    clearCameraAnimation();
    stopLocationTracking();
  };
  // A marker press already selected the point. Only a photo press can redirect
  // an ongoing flight and change zoom. Both need their popup controls reachable.
  const revealPopup = async (reference: MapPointReference, photo?: Point) => {
    const requestId = ++nextVisibilityRequestId.current;
    const release = stopLocationTracking();
    cancelPendingCameraMovement();
    if (release) {
      clearCameraAnimation();
      await release;
      if (!navigation.isFocused() || nextVisibilityRequestId.current !== requestId) return;
    }
    const camera = cameraRef.current;
    const isCameraAnimating = !!camera && Date.now() < cameraAnimationEndRef.current;
    if (photo && isCameraAnimating) {
      const target = { ...cameraTargetRef.current, ...pointCameraTarget(photo) };
      markCameraAnimationStart(PHOTO_FLY_DURATION_MS, target);
      // Camera.flyTo omits the mode in this rnmapbox version; specify it so
      // Android also starts a flight, preserving any pending orientation change.
      camera.setCamera({
        ...target,
        animationMode: 'flyTo',
        animationDuration: PHOTO_FLY_DURATION_MS,
      });
    }
    if (photo) useMapBrowse.getState().selectMapPoint(reference);
    setVisibilityRequest({
      id: requestId,
      ...reference,
      interruptCamera: isCameraAnimating,
      cameraAnimationEndTime: isCameraAnimating ? cameraAnimationEndRef.current : undefined,
    });
  };
  const handleViewportPointSelect = ({ point, bangumi }: ViewportImagePoint) =>
    revealPopup({ bangumiId: bangumi.id, pointId: point.id }, point);
  const handle3DBuildingsChange = async (enabled: boolean) => {
    const requestId = ++nextVisibilityRequestId.current;
    setVisibilityRequest(null);
    const release = stopLocationTracking();
    setShow3DBuildings(enabled);
    if (release) {
      await release;
      if (!navigation.isFocused() || requestId !== nextVisibilityRequestId.current) return;
    }
    const camera = cameraRef.current;
    if (!camera) return;
    const pitch = enabled ? MAP_3D_PITCH : 0;
    markCameraAnimationStart(500, { pitch });
    camera.setCamera({
      pitch,
      animationDuration: 500,
      animationMode: 'easeTo',
    });
  };

  return (
    <View style={styles.container} onLayout={walking.onLayout}>
      <MapContainer
        ref={setCameraRef}
        onBrowsePointPress={preview ? undefined : revealPopup}
        onPreviewWalk={point && !preview ? openWalkingPreview : undefined}
        walkingRouteLayer={walking.layer}
        walkingRouteHeaderHeight={walking.headerHeight}
        scaleBarPosition={preview ? { left: 14, bottom: cardBottom + (walking.footerHeight ?? 0) + 12 } : undefined}
        insets={insets}
        bangumis={bangumis}
        styleIndex={styleIndex}
        show3DBuildings={!preview && show3DBuildings}
        showPointImageMarkers={showPointImageMarkers}
        locationPuckActive={isLocationPuckActive && preview?.phase !== 'ready'}
        locationPuckRevision={locationPuckRevision}
        androidPuckCoordinate={walking.locate.androidPuckCoordinate}
        locationViewportRef={locationViewportRef}
        onLocationFollowInterrupted={handleFollowInterrupted}
        onCameraChange={preview ? undefined : handleCameraChange}
        onViewportChange={({ center, zoom, heading, pitch }) => {
          if (center && !preview) currentView.current = { center, zoom, heading, pitch };
        }}
        onCameraAnimationStart={markCameraAnimationStart}
        onCameraGestureStart={handleCameraGestureStart}
        visibilityRequest={preview ? null : visibilityRequest}
        visibilityObstacles={visibilityObstacles}
        visibilityObstaclesReady={!!searchContainerLayout && !!upperControls && photosLayout !== undefined && tabBarInset !== null}
      />

      {!preview && (
        <>
          <View
            position="absolute"
            l="0"
            r="0"
            t={insets.top === 0 ? '7px' : insets.top}
            pt="7px"
            z={0}
            pointerEvents="box-none"
            onLayout={({ nativeEvent: { layout } }) => setSearchContainerLayout(layout)}
          >
            <View mx="13px">
              <SearchBox
                onPress={() => {
                  router.navigate('/search');
                }}
                readOnly
                placeholderTextColor="color-10"
              />
            </View>

            <MapTopBangumiIcons
              bangumis={bangumis}
              zoom={cameraState.zoom}
              bounds={cameraState.bounds}
              footprint={cameraState.footprint}
            />
          </View>

          {progress && <LoadingBadge progress={progress} insets={insets} onRetry={() => void initializeMapData()} />}

          <MapViewportPhotos bangumis={bangumis} viewport={cameraState} onSelect={handleViewportPointSelect} onLayoutChange={setPhotosLayout} />

          {!selectedBangumi && (
            <YStack
              r="7px"
              p={MAP_CONTROL_HIT_SLOP}
              position="absolute"
              b="26%"
              z={20}
              gap="13px"
              onLayout={({ nativeEvent: { layout } }) => setLowerControls(layout)}
            >
              <RandomPointButton onPress={handleRandomPoint} />
              <LocateButton
                loading={isLocating}
                mode={locateButtonMode}
                onPress={() => {
                  nextVisibilityRequestId.current++;
                  setVisibilityRequest(null);
                  void handleLocatePress();
                }}
              />
            </YStack>
          )}

          <YStack
            r="7px"
            p={MAP_CONTROL_HIT_SLOP}
            position="absolute"
            t={insets.top + MAP_TOP_CONTROLS_TOP_OFFSET}
            onLayout={({ nativeEvent: { layout } }) => setUpperControls(layout)}
            z={20}
            gap="13px"
          >
            {!selectedBangumi && <LayerSwitch styleIndex={styleIndex} onChange={handleStyleChange} />}
            <Building3DSwitch enabled={show3DBuildings} onChange={handle3DBuildingsChange} />
            {cameraState.zoom >= FILTER_MODE_MAP_ICON_ZOOM_THRESHOLD_SHOW_IMAGE && (
              <PointImageMarkerSwitch visible={showPointImageMarkers} onChange={setShowPointImageMarkers} />
            )}
          </YStack>
        </>
      )}

      <BangumiDetailSheet suspended={!!preview} />

      {preview && !guidance && (
        <View position="absolute" l={insets.left + 13} t={insets.top} z={20} pointerEvents="box-none">
          <Button
            variant="quiet"
            circular
            w={40}
            h={40}
            p="0"
            icon={<ArrowLeft size={ICON_BUTTON_ICON_SIZE} strokeWidth={2.25} color="primary" />}
            onPress={walking.close}
            aria-label={t('walking.homeBack')}
          />
        </View>
      )}
      {walking.card}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});
