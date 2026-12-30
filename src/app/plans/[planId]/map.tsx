import Building3DSwitch from '@/components/map/building-3d-switch';
import LayerSwitch from '@/components/map/layer-switch';
import LoadingBadge from '@/components/map/loading-badge';
import LocateButton from '@/components/map/locate-button';
import MapContainer from '@/components/map/map-container';
import MapControlSurface from '@/components/map/map-control-surface';
import MapTopBangumiIcons from '@/components/map/map-top-bangumi-icons';
import PointImageMarkerSwitch from '@/components/map/point-image-marker-switch';
import PlanMapPointCard, {
  PLAN_MAP_POINT_CARD_BOTTOM_OFFSET,
  PLAN_MAP_POINT_CARD_FALLBACK_HEIGHT,
} from '@/components/plan/plan-map-point-card';
import PlanMapPointListSheet from '@/components/plan/plan-map-point-list-sheet';
import type { PlanMapResolvedPoint } from '@/components/plan/plan-map-point-types';
import PlanWalkingLayer from '@/components/plan/plan-walking-layer';
import PlanWalkingPreview from '@/components/plan/plan-walking-preview';
import { StrictButton as Button } from '@/components/ui/strict-button';
import { useMapLocate } from '@/hooks/use-map-locate';
import { useThemedMapStyle } from '@/hooks/use-themed-map-style';
import { useWalkingPreview } from '@/hooks/use-walking-preview';
import { MAP_CONTROL_HIT_SLOP, MAP_CONTROL_ICON_SIZE, MAP_TOP_CONTROLS_TOP_OFFSET } from '@/lib/constants';
import { getPointFlyToZoom } from '@/lib/map-camera';
import { getPointTitle } from '@/lib/localized-data';
import { ICON_BUTTON_ICON_SIZE, SELECTED_MAP_POINT_DOT_DIAMETER } from '@/lib/ui-sizes';
import type { Bangumi, Point } from '@/services/types';
import type { MapPointReference, NearbyMapLocation } from '@/store/use-map-browse';
import { useMapData } from '@/store/use-map-data';
import { usePlans } from '@/store/use-plans';
import { createBangumiPointLookup } from '@/utils/bangumi-point-lookup';
import type { MapViewportState } from '@/utils/map-viewport';
import { getPlanPointMembership } from '@/utils/plan-point-membership';
import { getWalkingCamera } from '@/utils/walking-camera';
import { TrueSheet } from '@lodev09/react-native-true-sheet';
import type { Camera } from '@rnmapbox/maps';
import { ArrowLeft, List } from '@/components/icons';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text, View, YStack } from 'tamagui';

type CameraState = MapViewportState & { heading?: number; pitch?: number };
type PlanView = Pick<CameraState, 'center' | 'zoom' | 'heading' | 'pitch'>;

const POINT_CAMERA_TOP_PADDING = 110;
const POINT_CAMERA_BOTTOM_PADDING = 24;
const BACK_BUTTON_SIZE = 40;
const MAP_TAP_PAN_ONLY_ZOOM_THRESHOLD = 17;
const CARD_LIST_KEEP_ZOOM_THRESHOLD = 18;
const KEEP_ZOOM_VIEWPORT_MARGIN_RATIO = 0.5;
const PLAN_IMAGE_POINT_COUNT_THRESHOLD = 50;
const LARGE_PLAN_IMAGE_ZOOM_THRESHOLD = 16;
const LARGE_PLAN_IMAGE_DENSITY_ZOOM_THRESHOLD = 17;

type PointFocusSource = 'map-tap' | 'card-list' | 'refocus';

function findPoint(bangumis: Bangumi[], reference: MapPointReference | null): Point | null {
  if (!reference) return null;
  return (
    bangumis
      .find((bangumi) => bangumi.id === reference.bangumiId)
      ?.points.find((point) => point.id === reference.pointId) ?? null
  );
}

function isPointNearViewport(point: Point, bounds: CameraState['bounds']): boolean {
  if (!bounds) return false;
  const [latitude, longitude] = point.geo;
  const [west, south] = bounds.sw;
  const [east, north] = bounds.ne;
  const longitudeSpan = east < west ? east + 360 - west : east - west;
  const latitudeMargin = (north - south) * KEEP_ZOOM_VIEWPORT_MARGIN_RATIO;
  const longitudeMargin = longitudeSpan * KEEP_ZOOM_VIEWPORT_MARGIN_RATIO;
  const longitudeFromExpandedWest = (((longitude - west + longitudeMargin) % 360) + 360) % 360;
  return (
    latitude >= south - latitudeMargin &&
    latitude <= north + latitudeMargin &&
    (longitudeSpan + 2 * longitudeMargin >= 360 || longitudeFromExpandedWest <= longitudeSpan + 2 * longitudeMargin)
  );
}

function findCircularPoint(
  points: PlanMapResolvedPoint[],
  current: PlanMapResolvedPoint | null,
  direction: 'previous' | 'next',
): PlanMapResolvedPoint | null {
  if (!current || points.length === 0) return null;
  if (points.length === 1 && points[0].item.key === current.item.key) return null;

  const currentPoolIndex = points.findIndex((resolved) => resolved.item.key === current.item.key);
  if (currentPoolIndex >= 0) {
    const offset = direction === 'previous' ? -1 : 1;
    return points[(currentPoolIndex + offset + points.length) % points.length];
  }

  if (direction === 'next') {
    return points.find((resolved) => resolved.planIndex > current.planIndex) ?? points[0];
  }

  const previousPoints = points.filter((resolved) => resolved.planIndex < current.planIndex);
  return previousPoints[previousPoints.length - 1] ?? points[points.length - 1];
}

export default function PlanMapScreen() {
  const { t, i18n } = useTranslation();
  const { planId, bangumiId, pointId } = useLocalSearchParams<{
    planId: string;
    bangumiId?: string;
    pointId?: string;
  }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const cameraRef = useRef<Camera>(null);
  const currentViewportRef = useRef<CameraState | null>(null);
  // During a flight the live viewport still belongs to the previous point or route.
  const pendingPlanView = useRef<PlanView | null>(null);
  const clearPlanTarget = useCallback(() => {
    pendingPlanView.current = null;
  }, []);
  const pointListSheetRef = useRef<TrueSheet>(null);
  // Opening a plan or launching the external map must not prompt for location.
  const { handleLocate, getWalkingOrigin, isLocating, isLocationPuckActive, locationPuckRevision } = useMapLocate(
    cameraRef,
    clearPlanTarget,
    false,
  );
  const initialCameraApplied = useRef(false);
  const [isMapReady, setIsMapReady] = useState(false);
  const [styleIndex, setStyleIndex] = useThemedMapStyle();
  const [show3DBuildings, setShow3DBuildings] = useState(false);
  const [showPointImageMarkers, setShowPointImageMarkers] = useState(true);
  const [selectedBangumiIds, setSelectedBangumiIds] = useState<number[]>([]);
  const [cameraState, setCameraState] = useState<CameraState>({ zoom: 4.6, bounds: null });
  const [pointCardHeight, setPointCardHeight] = useState(PLAN_MAP_POINT_CARD_FALLBACK_HEIGHT);
  const [mapSize, setMapSize] = useState({ width: 0, height: 0 });
  const [previewLayout, setPreviewLayout] = useState<{ height: number; ready: boolean } | null>(null);
  const savedView = useRef<{ pointKey: string; viewport: PlanView | null } | null>(null);
  const plan = usePlans((state) => state.plans.find((item) => item.id === planId));
  const togglePoint = usePlans((state) => state.togglePoint);
  const data = useMapData((state) => state.data);
  const progress = useMapData((state) => state.progress);

  const initialPointReference = useMemo<MapPointReference | null>(() => {
    const parsedBangumiId = Number(bangumiId);
    return pointId && Number.isFinite(parsedBangumiId) ? { bangumiId: parsedBangumiId, pointId } : null;
  }, [bangumiId, pointId]);
  const [selectedPoint, setSelectedPoint] = useState<MapPointReference | null>(initialPointReference);
  const [nearbyLocation, setNearbyLocation] = useState<NearbyMapLocation | null>(null);

  const bangumiById = useMemo(
    () => new Map(data?.data.bangumis.map((bangumi, index) => [bangumi.id, { bangumi, index }] as const)),
    [data],
  );
  const planPointMembership = useMemo(() => getPlanPointMembership(plan?.items ?? []), [plan?.items]);
  const bangumis = useMemo<Bangumi[]>(() => {
    if (!data) return [];

    const pointIdsByBangumi = new Map<number, Set<string>>();
    for (const [bangumiId, pointId] of JSON.parse(planPointMembership) as [number, string][]) {
      const pointIds = pointIdsByBangumi.get(bangumiId) ?? new Set<string>();
      pointIds.add(pointId);
      pointIdsByBangumi.set(bangumiId, pointIds);
    }

    return Array.from(pointIdsByBangumi, ([id, pointIds]) => {
      const entry = bangumiById.get(id);
      if (!entry) return null;
      const { bangumi, index } = entry;
      const points = bangumi.points.filter((point) => pointIds.has(point.id));
      return points.length > 0 ? { bangumi: { ...bangumi, points }, index } : null;
    })
      .filter((entry): entry is { bangumi: Bangumi; index: number } => entry != null)
      .sort((a, b) => a.index - b.index)
      .map((entry) => entry.bangumi);
  }, [bangumiById, data, planPointMembership]);

  const resolvedPlanPoints = useMemo<PlanMapResolvedPoint[]>(() => {
    if (!plan) return [];
    const getBangumiPoints = createBangumiPointLookup(bangumis);
    return plan.items.flatMap((item, planIndex) => {
      const entry = getBangumiPoints(item.bangumiId);
      const point = entry?.pointsById.get(item.pointId);
      return entry && point ? [{ item, planIndex, bangumi: entry.bangumi, point }] : [];
    });
  }, [bangumis, plan]);

  const selectedResolvedPoint = useMemo(
    () =>
      selectedPoint
        ? (resolvedPlanPoints.find(
            (resolved) =>
              resolved.bangumi.id === selectedPoint.bangumiId && resolved.point.id === selectedPoint.pointId,
          ) ?? null)
        : null,
    [resolvedPlanPoints, selectedPoint],
  );

  const { preview, request, close, focusStep } = useWalkingPreview({
    planId,
    pointKey: selectedResolvedPoint?.item.key,
    destination: selectedResolvedPoint?.point.geo,
    language: i18n.resolvedLanguage ?? i18n.language,
    getWalkingOrigin,
  });
  const previewTitle =
    preview && selectedResolvedPoint
      ? getPointTitle(selectedResolvedPoint.point, i18n.resolvedLanguage) || t('unnamedLocation')
      : '';
  const cardBottom = insets.bottom + PLAN_MAP_POINT_CARD_BOTTOM_OFFSET;
  const bottomOverlayHeight = selectedResolvedPoint ? pointCardHeight + cardBottom : 0;

  const navigationPoints = useMemo(() => {
    const incompletePoints = resolvedPlanPoints.filter((resolved) => !resolved.item.completed);
    return incompletePoints.length > 0 ? incompletePoints : resolvedPlanPoints;
  }, [resolvedPlanPoints]);
  const previousPoint = useMemo(
    () => findCircularPoint(navigationPoints, selectedResolvedPoint, 'previous'),
    [navigationPoints, selectedResolvedPoint],
  );
  const nextPoint = useMemo(
    () => findCircularPoint(navigationPoints, selectedResolvedPoint, 'next'),
    [navigationPoints, selectedResolvedPoint],
  );

  const setCamera = useCallback((camera: Camera | null) => {
    cameraRef.current = camera;
  }, []);
  const handle3DBuildingsChange = useCallback((enabled: boolean) => {
    setShow3DBuildings(enabled);
    cameraRef.current?.setCamera({
      pitch: enabled ? 45 : 0,
      animationDuration: 500,
      animationMode: 'easeTo',
    });
  }, []);
  const handlePointCardHeightChange = useCallback((height: number) => {
    setPointCardHeight((current) => (current === height ? current : height));
  }, []);
  useEffect(() => {
    if (!isMapReady || initialCameraApplied.current || bangumis.length === 0) return;

    const camera = cameraRef.current;
    if (!camera) return;

    const initialPoint = findPoint(bangumis, initialPointReference);
    if (initialPoint) {
      const target: PlanView = {
        center: [initialPoint.geo[1], initialPoint.geo[0]],
        zoom: getPointFlyToZoom(initialPoint.density),
      };
      pendingPlanView.current = target;
      camera.setCamera({
        centerCoordinate: target.center,
        zoomLevel: target.zoom,
        animationMode: 'flyTo',
        padding: {
          paddingTop: insets.top + POINT_CAMERA_TOP_PADDING,
          paddingRight: 0,
          paddingBottom: bottomOverlayHeight + POINT_CAMERA_BOTTOM_PADDING,
          paddingLeft: 0,
        },
      });
      initialCameraApplied.current = true;
      return;
    }

    const points = bangumis
      .flatMap((bangumi) => bangumi.points)
      .filter((point) => point.geo[0] !== 0 || point.geo[1] !== 0);
    if (points.length === 0) return;
    if (points.length === 1) {
      const [lat, lng] = points[0].geo;
      camera.setCamera({
        centerCoordinate: [lng, lat],
        zoomLevel: getPointFlyToZoom(points[0].density),
        animationMode: 'flyTo',
        padding: {
          paddingTop: insets.top + POINT_CAMERA_TOP_PADDING,
          paddingRight: 0,
          paddingBottom: bottomOverlayHeight + POINT_CAMERA_BOTTOM_PADDING,
          paddingLeft: 0,
        },
      });
    } else {
      const latitudes = points.map((point) => point.geo[0]);
      const longitudes = points.map((point) => point.geo[1]);
      camera.fitBounds(
        [Math.max(...longitudes), Math.max(...latitudes)],
        [Math.min(...longitudes), Math.min(...latitudes)],
        [insets.top + 120, 60, bottomOverlayHeight + 36, 60],
        500,
      );
    }
    initialCameraApplied.current = true;
  }, [bangumis, bottomOverlayHeight, initialPointReference, insets.top, isMapReady]);

  const moveCameraToPoint = useCallback(
    (resolved: PlanMapResolvedPoint, source: PointFocusSource = 'refocus') => {
      const viewport = currentViewportRef.current;
      const currentZoom = viewport?.zoom ?? null;
      const panOnly = source === 'map-tap' && currentZoom !== null && currentZoom >= MAP_TAP_PAN_ONLY_ZOOM_THRESHOLD;
      const keepZoomForCardList =
        source === 'card-list' &&
        currentZoom !== null &&
        currentZoom >= CARD_LIST_KEEP_ZOOM_THRESHOLD &&
        isPointNearViewport(resolved.point, viewport?.bounds ?? null);
      const panAtCurrentZoom = panOnly || keepZoomForCardList;
      const target: PlanView = {
        center: [resolved.point.geo[1], resolved.point.geo[0]],
        zoom: panAtCurrentZoom ? currentZoom : getPointFlyToZoom(resolved.point.density),
        heading: viewport?.heading,
        pitch: viewport?.pitch,
      };
      pendingPlanView.current = target;
      cameraRef.current?.setCamera({
        centerCoordinate: target.center,
        zoomLevel: panAtCurrentZoom ? undefined : target.zoom,
        animationMode: source === 'map-tap' || keepZoomForCardList ? 'easeTo' : 'flyTo',
        animationDuration: panAtCurrentZoom ? 200 : 1000,
        padding: {
          paddingTop: insets.top + POINT_CAMERA_TOP_PADDING,
          paddingRight: 0,
          paddingBottom: pointCardHeight + cardBottom + POINT_CAMERA_BOTTOM_PADDING,
          paddingLeft: 0,
        },
      });
    },
    [cardBottom, insets.top, pointCardHeight],
  );

  const focusPoint = useCallback(
    (resolved: PlanMapResolvedPoint, source: PointFocusSource = 'card-list') => {
      if (selectedBangumiIds.length > 0 && !selectedBangumiIds.includes(resolved.bangumi.id)) {
        setSelectedBangumiIds([]);
      }
      if (selectedPoint?.bangumiId !== resolved.bangumi.id || selectedPoint.pointId !== resolved.point.id) {
        setNearbyLocation(null);
      }
      setSelectedPoint((current) =>
        current?.bangumiId === resolved.bangumi.id && current.pointId === resolved.point.id
          ? current
          : { bangumiId: resolved.bangumi.id, pointId: resolved.point.id },
      );
      moveCameraToPoint(resolved, source);
    },
    [moveCameraToPoint, selectedBangumiIds, selectedPoint],
  );
  const focusPreviousPoint = useCallback(() => {
    if (previousPoint) focusPoint(previousPoint);
  }, [focusPoint, previousPoint]);
  const focusNextPoint = useCallback(() => {
    if (nextPoint) focusPoint(nextPoint);
  }, [focusPoint, nextPoint]);
  const refocusSelectedPoint = useCallback(() => {
    if (selectedResolvedPoint) moveCameraToPoint(selectedResolvedPoint);
  }, [moveCameraToPoint, selectedResolvedPoint]);
  const toggleSelectedPointCompleted = useCallback(() => {
    if (selectedResolvedPoint && plan) togglePoint(plan.id, selectedResolvedPoint.item.key);
  }, [plan, selectedResolvedPoint, togglePoint]);

  function openPreview() {
    if (!selectedResolvedPoint) return;
    savedView.current = {
      pointKey: selectedResolvedPoint.item.key,
      viewport: pendingPlanView.current ?? (initialCameraApplied.current ? currentViewportRef.current : null),
    };
    setNearbyLocation(null);
    setPreviewLayout(null);
    void request();
  }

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
    const camera = cameraRef.current;
    if (!camera || !isMapReady) return;
    if (!preview) {
      const saved = savedView.current;
      savedView.current = null;
      if (!saved || saved.pointKey !== selectedResolvedPoint?.item.key) return;
      // A deep-linked point card can be tapped before the first camera event.
      const previous = saved.viewport;
      if (!previous?.center) {
        refocusSelectedPoint();
        return;
      }
      pendingPlanView.current = previous;
      camera.setCamera({
        centerCoordinate: previous.center,
        zoomLevel: previous.zoom,
        heading: previous.heading,
        pitch: previous.pitch,
        padding: {
          paddingTop: insets.top + POINT_CAMERA_TOP_PADDING,
          paddingRight: 0,
          paddingBottom: bottomOverlayHeight + POINT_CAMERA_BOTTOM_PADDING,
          paddingLeft: 0,
        },
        animationDuration: 400,
        animationMode: 'easeTo',
      });
      return;
    }
    if (preview.phase !== 'ready' || !mapSize.width || !mapSize.height || !previewLayout?.ready) return;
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
    bottomOverlayHeight,
    cardBottom,
    insets.left,
    insets.right,
    insets.top,
    isMapReady,
    mapSize,
    preview,
    previewLayout,
    refocusSelectedPoint,
    selectedResolvedPoint?.item.key,
  ]);

  const handlePointSelect = useCallback(
    (reference: MapPointReference) => {
      const resolved = resolvedPlanPoints.find(
        (candidate) => candidate.bangumi.id === reference.bangumiId && candidate.point.id === reference.pointId,
      );
      if (resolved) focusPoint(resolved, 'map-tap');
    },
    [focusPoint, resolvedPlanPoints],
  );

  const handleMapPress = () => {
    setNearbyLocation(null);
  };

  const handleSelectFromList = useCallback(
    (resolved: PlanMapResolvedPoint) => {
      focusPoint(resolved);
      void pointListSheetRef.current?.dismiss();
    },
    [focusPoint],
  );

  const handleToggleCompletedFromList = useCallback(
    (resolved: PlanMapResolvedPoint) => togglePoint(planId, resolved.item.key),
    [planId, togglePoint],
  );

  const handleToggleBangumi = useCallback(
    (id: number) => {
      const wasSelected = selectedBangumiIds.includes(id);
      const nextSelectedIds = wasSelected
        ? selectedBangumiIds.filter((selectedId) => selectedId !== id)
        : [...selectedBangumiIds, id];

      setSelectedBangumiIds(nextSelectedIds);
      if (selectedPoint && nextSelectedIds.length > 0 && !nextSelectedIds.includes(selectedPoint.bangumiId)) {
        setSelectedPoint(null);
      }
    },
    [selectedBangumiIds, selectedPoint],
  );

  return (
    <View
      flex={1}
      onLayout={({ nativeEvent: { layout } }) => {
        const { width, height } = layout;
        setMapSize((current) => (current.width === width && current.height === height ? current : { width, height }));
      }}
    >
      <Stack.Screen options={{ headerShown: false }} />
      {plan ? (
        <>
          <MapContainer
            ref={setCamera}
            mode="plan"
            planRouteLayer={preview ? <PlanWalkingLayer preview={preview} title={previewTitle} /> : undefined}
            insets={insets}
            bangumis={bangumis}
            styleIndex={styleIndex}
            show3DBuildings={!preview && show3DBuildings}
            showPointImageMarkers={showPointImageMarkers}
            planPointImageZoomThreshold={
              plan.items.length > PLAN_IMAGE_POINT_COUNT_THRESHOLD ? LARGE_PLAN_IMAGE_ZOOM_THRESHOLD : undefined
            }
            planPointImageDensityZoomThreshold={LARGE_PLAN_IMAGE_DENSITY_ZOOM_THRESHOLD}
            locationPuckActive={isLocationPuckActive && preview?.phase !== 'ready'}
            locationPuckRevision={locationPuckRevision}
            scaleBarPosition={{
              left: 14,
              bottom: (preview && previewLayout ? cardBottom + previewLayout.height : bottomOverlayHeight) + 12,
            }}
            onMapReady={() => setIsMapReady(true)}
            selectedPoint={selectedPoint}
            nearbyLocation={nearbyLocation}
            selectedBangumiIds={selectedBangumiIds}
            maxPointMarkerDiameter={SELECTED_MAP_POINT_DOT_DIAMETER - 2}
            onPointSelect={preview ? undefined : handlePointSelect}
            onNearbyLocationOpen={preview ? undefined : setNearbyLocation}
            onMapPress={handleMapPress}
            onCameraChange={preview ? undefined : setCameraState}
            onViewportChange={(viewport) => {
              currentViewportRef.current = viewport;
            }}
            onCameraGestureStart={clearPlanTarget}
            onMapIdle={() => {
              // A queued idle event from the previous camera can arrive after a new selection.
              const target = pendingPlanView.current?.center;
              const center = currentViewportRef.current?.center;
              if (target && center && target.every((value, i) => Math.abs(value - center[i]) < 1e-6)) clearPlanTarget();
            }}
          />

          <View position="absolute" l={preview ? insets.left + 13 : 13} t={insets.top} z={20} pointerEvents="box-none">
            <Button
              variant="quiet"
              circular
              w={BACK_BUTTON_SIZE}
              h={BACK_BUTTON_SIZE}
              p="0"
              icon={<ArrowLeft size={ICON_BUTTON_ICON_SIZE} strokeWidth={2.25} color="primary" />}
              onPress={preview ? close : () => router.back()}
              aria-label={preview ? t('walking.back') : t('backToPilgrimagePlans', { defaultValue: '返回巡礼计划' })}
            />
          </View>

          {/* Keep the carousel measurements and loaded images across preview transitions. */}
          <View
            position="absolute"
            inset={0}
            opacity={preview ? 0 : 1}
            pointerEvents={preview ? 'none' : 'box-none'}
            accessibilityElementsHidden={!!preview}
            importantForAccessibility={preview ? 'no-hide-descendants' : 'auto'}
          >
            <YStack position="absolute" l="0" r="0" t={insets.top + BACK_BUTTON_SIZE} z={20} pointerEvents="box-none">
              <MapTopBangumiIcons
                bangumis={bangumis}
                zoom={cameraState.zoom}
                bounds={cameraState.bounds}
                footprint={cameraState.footprint}
                alwaysVisible
                showOpenedBangumiDetails={false}
                filter={{
                  selectedBangumiIds,
                  onToggleBangumi: handleToggleBangumi,
                  onClear: () => setSelectedBangumiIds([]),
                }}
              />
            </YStack>

            <YStack
              r="7px"
              p={MAP_CONTROL_HIT_SLOP}
              position="absolute"
              t={insets.top + MAP_TOP_CONTROLS_TOP_OFFSET}
              z={20}
              gap="13px"
            >
              <LayerSwitch styleIndex={styleIndex} onChange={setStyleIndex} />
              <Building3DSwitch enabled={show3DBuildings} onChange={handle3DBuildingsChange} />
              <PointImageMarkerSwitch visible={showPointImageMarkers} onChange={setShowPointImageMarkers} />
            </YStack>

            <YStack
              r="7px"
              p={MAP_CONTROL_HIT_SLOP}
              position="absolute"
              b={bottomOverlayHeight > 0 ? bottomOverlayHeight + 20 : insets.bottom + 24}
              z={20}
              gap="13px"
            >
              <Pressable
                hitSlop={MAP_CONTROL_HIT_SLOP}
                style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                onPress={() => pointListSheetRef.current?.present()}
                accessibilityRole="button"
                accessibilityLabel={t('viewPlanLocations', { defaultValue: '查看计划点位' })}
              >
                <MapControlSurface>
                  <List size={MAP_CONTROL_ICON_SIZE} strokeWidth={2.1} color="color-11" />
                </MapControlSurface>
              </Pressable>
              <LocateButton loading={isLocating} onPress={handleLocate} />
            </YStack>

            {selectedResolvedPoint ? (
              <PlanMapPointCard
                resolved={selectedResolvedPoint}
                previous={previousPoint}
                next={nextPoint}
                total={plan.items.length}
                bottomInset={insets.bottom}
                onPrevious={focusPreviousPoint}
                onNext={focusNextPoint}
                onRefocus={refocusSelectedPoint}
                onPreviewWalk={openPreview}
                onToggleCompleted={toggleSelectedPointCompleted}
                onHeightChange={handlePointCardHeightChange}
              />
            ) : null}
          </View>

          {preview && selectedResolvedPoint && (
            <PlanWalkingPreview
              resolved={selectedResolvedPoint}
              title={previewTitle}
              preview={preview}
              insets={insets}
              bottom={cardBottom}
              onClose={close}
              onRetry={request}
              onStep={focusStep}
              onCollapseFocusedStep={collapseFocusedStep}
              onHeightChange={measurePreview}
            />
          )}

          <PlanMapPointListSheet
            ref={pointListSheetRef}
            points={resolvedPlanPoints}
            selectedKey={selectedResolvedPoint?.item.key}
            onSelect={handleSelectFromList}
            onToggleCompleted={handleToggleCompletedFromList}
          />

          {progress && <LoadingBadge progress={progress} insets={insets} />}
        </>
      ) : (
        <YStack flex={1} bg="pageBackground" items="center" justify="center">
          <Text color="color-11">
            {t('thePlanDoesNotExistOrHasBeenDeleted', { defaultValue: '计划不存在或已被删除' })}
          </Text>
          <View position="absolute" l="0-5" t={insets.top}>
            <Button
              variant="quiet"
              w={44}
              h={44}
              p="0"
              icon={<ArrowLeft size={ICON_BUTTON_ICON_SIZE} strokeWidth={2.25} color="color-12" />}
              onPress={() => router.back()}
              aria-label={t('backToPilgrimagePlans', { defaultValue: '返回巡礼计划' })}
            />
          </View>
        </YStack>
      )}
    </View>
  );
}
