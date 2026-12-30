import { useMapThumbnails } from '@/hooks/use-map-thumbnails';
import {
  FILTER_MODE_MAP_ICON_ZOOM_THRESHOLD_SHOW_IMAGE,
  MAP_ICON_ZOOM_THRESHOLD_SHOW_IMAGE,
  MAP_IMAGE_PRIORITY_BASE_ZOOM_OFFSET,
  SELECTED_MAP_POINT_LAYER_ID,
} from '@/lib/constants';
import { buildImageUrl } from '@/services/handlers';
import type { Bangumi, Point } from '@/services/types';
import { useMapBangumiFilter } from '@/store/use-map-bangumi-filter';
import { useMapBrowse } from '@/store/use-map-browse';
import { getStableMapImageSortKeys } from '@/utils/map-image-sort';
import { getPointImageId, POINT_IMAGE_STYLE } from '@/utils/map-point-style';
import type { SelectedMapPointData } from '@/utils/selected-map-point-source';
import { Images, ShapeSource, SymbolLayer } from '@rnmapbox/maps';
import { useDebounce } from 'ahooks';
import { memo, useMemo } from 'react';
import { Platform } from 'react-native';
import type { Bounds } from './map-container';

const IMAGE_MARKER_UPDATE_DELAY_MS = 600;

type Props = {
  bangumis: Bangumi[];
  selected?: SelectedMapPointData | null;
  paused?: boolean;
  zoom: number;
  bounds: Bounds | null;
  onPointSelect?: (point: Point, bangumi: Bangumi, screenPoint: { x: number; y: number }) => void;
  selectedBangumiIds?: number[];
  filteredBangumiId?: number | null;
  ignoreZoomThreshold?: boolean;
  zoomThresholdOverride?: number;
  densityZoomThresholdOverride?: number;
};

type ImageMarkerCandidate = {
  point: Point;
  bangumi: Bangumi;
  imageUrl: string;
  order: number;
};

type ImageMarkerIndex = {
  candidates: ImageMarkerCandidate[];
  byLatitude: ImageMarkerCandidate[];
  stableSortKeys: Uint32Array;
};

type ReadyImage = { candidate: ImageMarkerCandidate; iconImage: string };

type LayerProps = {
  visible: ReadyImage[];
  bangumis: Bangumi[];
  onPointSelect?: Props['onPointSelect'];
  stableSortKeys: Uint32Array;
};

/** 判断点位是否在可视区域内 */
function isInBounds(geo: [number, number], bounds: Bounds): boolean {
  const [lat, lng] = geo;
  const [swLng, swLat] = bounds.sw;
  const [neLng, neLat] = bounds.ne;
  return lat >= swLat && lat <= neLat && lng >= swLng && lng <= neLng;
}

function firstLatitudeAtLeast(items: ImageMarkerCandidate[], latitude: number): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (items[middle].point.geo[0] < latitude) low = middle + 1;
    else high = middle;
  }
  return low;
}

function firstLatitudeAbove(items: ImageMarkerCandidate[], latitude: number): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (items[middle].point.geo[0] <= latitude) low = middle + 1;
    else high = middle;
  }
  return low;
}

function getVisibleCandidates(
  candidates: ImageMarkerCandidate[],
  byLatitude: ImageMarkerCandidate[],
  bounds: Bounds | null,
): ImageMarkerCandidate[] {
  if (!bounds) return candidates;
  const south = bounds.sw[1];
  const north = bounds.ne[1];
  if (south > north) return [];

  // Keep the original full-scan path for unusual bounds and wide viewports.
  if (!Number.isFinite(south) || !Number.isFinite(north)) {
    return candidates.filter((item) => isInBounds(item.point.geo, bounds));
  }
  const start = firstLatitudeAtLeast(byLatitude, south);
  const end = firstLatitudeAbove(byLatitude, north);
  if (end - start >= candidates.length / 2) {
    return candidates.filter((item) => isInBounds(item.point.geo, bounds));
  }

  const visible: ImageMarkerCandidate[] = [];
  for (let index = start; index < end; index++) {
    const item = byLatitude[index];
    if (isInBounds(item.point.geo, bounds)) visible.push(item);
  }
  // Symbol order and duplicate image keys must match the original data order.
  return visible.sort((a, b) => a.order - b.order);
}

const imageMarkerIndexCache = new WeakMap<Bangumi[], ImageMarkerIndex>();

function getImageMarkerIndex(bangumis: Bangumi[]): ImageMarkerIndex {
  const cached = imageMarkerIndexCache.get(bangumis);
  if (cached) return cached;

  const candidates: ImageMarkerCandidate[] = [];
  for (const bangumi of bangumis) {
    for (const point of bangumi.points) {
      if (!point.image || (point.geo[0] === 0 && point.geo[1] === 0)) continue;
      candidates.push({
        point,
        bangumi,
        imageUrl: buildImageUrl(point.image, 'plan=h160'),
        order: candidates.length,
      });
    }
  }

  const byLatitude = candidates
    .filter((item) => Number.isFinite(item.point.geo[0]))
    .sort((a, b) => a.point.geo[0] - b.point.geo[0] || a.order - b.order);
  const index = { candidates, byLatitude, stableSortKeys: getStableMapImageSortKeys(byLatitude, candidates.length) };
  imageMarkerIndexCache.set(bangumis, index);
  return index;
}

const PointImageLayer = memo(
  function PointImageLayer({ visible, bangumis, onPointSelect, stableSortKeys }: LayerProps) {
    const features: GeoJSON.Feature[] = [];
    for (const { candidate: item, iconImage } of visible) {
      const stableSortKey = stableSortKeys[item.order];
      features.push({
        type: 'Feature',
        geometry: {
          type: 'Point',
          coordinates: [item.point.geo[1], item.point.geo[0]],
        },
        properties: {
          id: item.point.id,
          bangumiId: item.bangumi.id,
          iconImage,
          sortKey: stableSortKey ? stableSortKey - 1 : -item.point.geo[0],
        },
      });
    }
    const geojson = { type: 'FeatureCollection', features } as GeoJSON.FeatureCollection;

    const handlePress = (event: { features: GeoJSON.Feature[]; point: { x: number; y: number } }) => {
      // e.features里包含了点击区域内重叠的点位，需要根据sortKey排序，取sortKey最大的点位, sortKey越大层级越高
      const feature = event.features?.reduce<GeoJSON.Feature | null>((acc, curr) => {
        const accVal = acc?.properties?.sortKey ?? -Infinity;
        const currVal = curr?.properties?.sortKey ?? -Infinity;
        return currVal > accVal ? curr : acc;
      }, null);
      if (!feature?.properties) return;
      const pointId = feature.properties.id as string | undefined;
      const bangumiId = feature.properties.bangumiId as number | undefined;
      if (!pointId || bangumiId == null) return;

      for (const b of bangumis) {
        if (b.id !== bangumiId) continue;
        for (const p of b.points) {
          if (p.id === pointId) {
            onPointSelect?.(p, b, event.point);
            return;
          }
        }
      }
    };

    return (
      <ShapeSource id="point-images-source" shape={geojson} onPress={handlePress} hitbox={{ width: 0, height: 0 }}>
        {/* Keep the original sprite in place while the selection moves above it. */}
        <SymbolLayer
          id="point-images-layer"
          belowLayerID={SELECTED_MAP_POINT_LAYER_ID}
          style={{ ...POINT_IMAGE_STYLE, symbolSortKey: ['get', 'sortKey'] }}
        />
      </ShapeSource>
    );
  },
  (previous, next) =>
    previous.bangumis === next.bangumis &&
    previous.onPointSelect === next.onPointSelect &&
    previous.stableSortKeys === next.stableSortKeys &&
    previous.visible.length === next.visible.length &&
    previous.visible.every(({ candidate, iconImage }, index) =>
      candidate === next.visible[index].candidate && iconImage === next.visible[index].iconImage,
    ),
);

// RNMapbox's Android loader expects absolute paths for files. On iOS the
// image loader consumes a URL. Both use the source's unscaled pixel dimensions.
function localImage(file: string) {
  const uri = Platform.OS === 'android' && file.startsWith('file://') ? decodeURIComponent(file.slice(7)) : file;
  return { uri };
}

// RNMapbox iOS re-enqueues every {uri} in a changed dictionary. Android keeps
// removed keys until the owning Images unmounts. Give each unique visible file
// its own lifetime, independent of the points and layers referencing it.
function ThumbnailImage({ file }: { file: string }) {
  return <Images images={{ [getPointImageId(file)]: localImage(file) }} />;
}

export default function PointImageMarkers({
  bangumis,
  selected,
  paused = false,
  zoom,
  bounds,
  onPointSelect,
  selectedBangumiIds,
  filteredBangumiId,
  ignoreZoomThreshold = false,
  zoomThresholdOverride,
  densityZoomThresholdOverride,
}: Props) {
  const storedFilteredBangumiId = useMapBrowse((state) => state.filteredBangumiId);
  const storedSelectedMapBangumiIds = useMapBangumiFilter((state) => state.selectedBangumiIds);
  const activeFilteredBangumiId = filteredBangumiId === undefined ? storedFilteredBangumiId : filteredBangumiId;
  const activeSelectedBangumiIds = selectedBangumiIds ?? storedSelectedMapBangumiIds;
  const isFilterActive = activeFilteredBangumiId !== null || activeSelectedBangumiIds.length > 0;
  // useDebounce depends on reference identity. Keep zoom and bounds in one stable
  // snapshot so an update cannot combine a new zoom with an old viewport.
  const viewport = useMemo(() => ({ zoom, bounds }), [zoom, bounds]);
  const settledViewport = useDebounce(ignoreZoomThreshold ? null : viewport, { wait: IMAGE_MARKER_UPDATE_DELAY_MS });
  const imageZoom = ignoreZoomThreshold ? zoom : (settledViewport?.zoom ?? zoom);
  const imageBounds = ignoreZoomThreshold ? bounds : (settledViewport?.bounds ?? null);

  const zoomThreshold =
    zoomThresholdOverride ??
    (isFilterActive ? FILTER_MODE_MAP_ICON_ZOOM_THRESHOLD_SHOW_IMAGE : MAP_ICON_ZOOM_THRESHOLD_SHOW_IMAGE);
  // 出图阈值与稀疏度基准可独立调整，避免提前出图时增加相同 zoom 下的图片数量。
  // 稀疏曲线以 density threshold + 偏移 为基准级（最低 priority 门槛为 3），
  // 之后每降低一级 zoom，最低 priority 门槛翻倍。
  const imagePriorityBaseZoom = (densityZoomThresholdOverride ?? zoomThreshold) + MAP_IMAGE_PRIORITY_BASE_ZOOM_OFFSET;
  const belowZoomThreshold = !ignoreZoomThreshold && (imageZoom < zoomThreshold || !imageBounds);
  const minimumImagePriority = ignoreZoomThreshold ? 0 : 3 * 2 ** (imagePriorityBaseZoom - imageZoom);

  // The initial map is far below the image threshold. Do not build the full
  // image index until the viewport can actually display image markers.
  const imageMarkerIndex = useMemo(
    () => (belowZoomThreshold ? null : getImageMarkerIndex(bangumis)),
    [bangumis, belowZoomThreshold],
  );
  // Match the website's order: query the viewport first, then apply sparsity to
  // those points. Filtering preserves candidate references for PointImageLayer.
  // Selection must not rerun the viewport search or invalidate the source payload.
  const visible = useMemo(() => {
    if (!imageMarkerIndex) return [];
    const inBounds = getVisibleCandidates(imageMarkerIndex.candidates, imageMarkerIndex.byLatitude, imageBounds);
    const selectedIds = new Set(activeSelectedBangumiIds);
    return inBounds.filter((item) => {
      if (activeFilteredBangumiId !== null && item.bangumi.id !== activeFilteredBangumiId) return false;
      if (activeFilteredBangumiId === null && selectedIds.size > 0 && !selectedIds.has(item.bangumi.id)) return false;
      return ignoreZoomThreshold || !(item.point.priority < minimumImagePriority);
    });
  }, [
    imageMarkerIndex,
    imageBounds,
    activeSelectedBangumiIds,
    activeFilteredBangumiId,
    ignoreZoomThreshold,
    minimumImagePriority,
  ]);

  const selectedUrl = selected?.point.image ? buildImageUrl(selected.point.image, 'plan=h160') : undefined;
  const files = useMapThumbnails(visible, selectedUrl, paused);
  // Only registered photos contribute symbols or hit targets. In particular,
  // a failed crop must never cover the ordinary circle with a blank rectangle.
  const { images, ready } = useMemo(() => {
    const images = new Set<string>();
    const ready: ReadyImage[] = [];
    for (const candidate of visible) {
      const file = files.get(candidate.imageUrl);
      if (!file) continue;
      images.add(file);
      ready.push({ candidate, iconImage: getPointImageId(file) });
    }
    return { images, ready };
  }, [visible, files]);

  // A plan selection can also lie outside the viewport or below the density threshold.
  const selectedFile = selectedUrl && files.get(selectedUrl);
  if (!ready.length && !selectedFile) return null;
  const registeredImages = [...images];
  if (selectedFile && !images.has(selectedFile)) registeredImages.push(selectedFile);
  return (
    <>
      {registeredImages.map((file) => <ThumbnailImage key={file} file={file} />)}
      {!paused && imageMarkerIndex && ready.length > 0 && (
        <PointImageLayer
          visible={ready}
          bangumis={bangumis}
          onPointSelect={onPointSelect}
          stableSortKeys={imageMarkerIndex.stableSortKeys}
        />
      )}
    </>
  );
}
