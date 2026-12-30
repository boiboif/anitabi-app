import { useSelectedMapThumbnail } from '@/hooks/use-map-thumbnails';
import { MAP_MARKER_HITBOX, SELECTED_MAP_POINT_LAYER_ID } from '@/lib/constants';
import { SELECTED_MAP_POINT_DOT_DIAMETER } from '@/lib/ui-sizes';
import { buildImageUrl } from '@/services/handlers';
import type { Bangumi, Point } from '@/services/types';
import {
  getMapPointCircleStyle,
  getPointImageId,
  PLAN_POINT_STROKE_WIDTH,
  POINT_IMAGE_HEIGHT,
  POINT_IMAGE_OFFSET_Y,
  POINT_IMAGE_RADIUS,
  POINT_IMAGE_SCALE,
  POINT_IMAGE_STYLE,
  POINT_IMAGE_WIDTH,
} from '@/utils/map-point-style';
import { getSelectedMapPointSource, type SelectedMapPointData } from '@/utils/selected-map-point-source';
import { CircleLayer, Images, Image as MapboxImage, ShapeSource, SymbolLayer } from '@rnmapbox/maps';
import { useLayoutEffect, useMemo, useRef, type ComponentRef } from 'react';
import { useTheme, View } from 'tamagui';

export type MarkerHitRect = { left: number; top: number; right: number; bottom: number };

export function getSelectedPlanMarkerKey(bangumiId: number, pointId: string, showImage: boolean, image?: string): string {
  return JSON.stringify([bangumiId, pointId, showImage, showImage ? image : null]);
}

type BrowseLayerProps = {
  selected?: SelectedMapPointData | null;
  maxVisualDiameter?: number;
  onPress: (point: Point, bangumi: Bangumi) => void;
};

export function SelectedMapPointLayer({ selected, maxVisualDiameter, onPress }: BrowseLayerProps) {
  const shape = useMemo(() => getSelectedMapPointSource(selected), [selected]);
  return (
    <ShapeSource
      id="selected-map-point-source"
      shape={shape}
      hitbox={MAP_MARKER_HITBOX}
      onPress={() => {
        if (selected) onPress(selected.point, selected.bangumi);
      }}
    >
      {/* An empty source keeps the ordering anchor mounted without an always-false filter. */}
      <CircleLayer id={SELECTED_MAP_POINT_LAYER_ID} style={getMapPointCircleStyle(maxVisualDiameter)} />
    </ShapeSource>
  );
}

const CENTER_ID = 'selected-plan-dot-center';
const PHOTO_ID = 'selected-plan-photo';
const FRAME_ID = 'selected-plan-photo-frame';
const BORDER = 3;
const FRAME_WIDTH = POINT_IMAGE_WIDTH * POINT_IMAGE_SCALE + 2 * BORDER;
const FRAME_HEIGHT = POINT_IMAGE_HEIGHT * POINT_IMAGE_SCALE + 2 * BORDER;
const DOT_RADIUS = SELECTED_MAP_POINT_DOT_DIAMETER / 2;
const CENTER_RADIUS = 3.5;
// Mapbox multiplies iconOffset by iconSize. The unscaled frame extends outside the photo.
const FRAME_BOTTOM = POINT_IMAGE_OFFSET_Y * POINT_IMAGE_SCALE + BORDER;
const NO_TRANSITION = { duration: 0, delay: 0 };

type PlanLayerProps = {
  selected: SelectedMapPointData | null;
  styleIndex: number;
  hidden?: boolean;
  showImage: boolean;
  onHitRectsChange: (key: string, rects: MarkerHitRect[]) => void;
};

export function SelectedPlanMapPointLayer({ selected, styleIndex, hidden, showImage, onHitRectsChange }: PlanLayerProps) {
  const primary = useTheme().primary.val;
  // A style replacement can drop the offscreen texture without emitting a
  // missing-image event. Recreate only this registration for the new style.
  const frameImage = `${FRAME_ID}-${styleIndex}`;
  const frameRef = useRef<ComponentRef<typeof MapboxImage>>(null);
  const file = useSelectedMapThumbnail(
    showImage && selected?.point.image ? buildImageUrl(selected.point.image, 'plan=h160') : undefined,
  );
  const iconImage = file ? getPointImageId(file) : undefined;
  const shape = useMemo(() => getSelectedMapPointSource(selected, iconImage), [selected, iconImage]);
  const key = selected
    ? getSelectedPlanMarkerKey(selected.bangumi.id, selected.point.id, showImage, selected.point.image)
    : null;

  useLayoutEffect(() => {
    if (!key || hidden) return;
    const rects = [{ left: -DOT_RADIUS, top: -DOT_RADIUS, right: DOT_RADIUS, bottom: DOT_RADIUS }];
    if (iconImage) {
      rects.push({
        left: -FRAME_WIDTH / 2,
        right: FRAME_WIDTH / 2,
        top: FRAME_BOTTOM - FRAME_HEIGHT,
        bottom: FRAME_BOTTOM,
      });
    }
    onHitRectsChange(key, rects);
  }, [key, hidden, iconImage, onHitRectsChange]);

  useLayoutEffect(() => {
    const request = requestAnimationFrame(() => frameRef.current?.refresh());
    return () => cancelAnimationFrame(request);
  }, [primary, frameImage]);

  return (
    <>
      <Images
        key={frameImage}
        onImageMissing={(name) => {
          if (name === frameImage) frameRef.current?.refresh();
        }}
      >
        <MapboxImage name={frameImage} ref={frameRef}>
          <View
            collapsable={false}
            w={FRAME_WIDTH}
            h={FRAME_HEIGHT}
            rounded={POINT_IMAGE_RADIUS + BORDER}
            borderWidth={BORDER}
            borderColor="primary"
          />
        </MapboxImage>
      </Images>
      <ShapeSource id="selected-map-point-source" shape={shape}>
        {/* All ordinary markers sit below this dot. Its photo and frame cover the upper edge. */}
        <CircleLayer
          id={SELECTED_MAP_POINT_LAYER_ID}
          style={{
            circleColor: primary,
            circleRadius: DOT_RADIUS - PLAN_POINT_STROKE_WIDTH,
            circleStrokeWidth: PLAN_POINT_STROKE_WIDTH,
            circleStrokeColor: '#ffffff',
            circlePitchAlignment: 'viewport',
            circlePitchScale: 'viewport',
            circleOpacity: hidden ? 0 : 1,
            circleStrokeOpacity: hidden ? 0 : 1,
            circleOpacityTransition: NO_TRANSITION,
            circleStrokeOpacityTransition: NO_TRANSITION,
          }}
        />
        <CircleLayer
          id={CENTER_ID}
          aboveLayerID={SELECTED_MAP_POINT_LAYER_ID}
          style={{
            circleColor: '#ffffff',
            circleRadius: CENTER_RADIUS,
            circlePitchAlignment: 'viewport',
            circlePitchScale: 'viewport',
            circleOpacity: hidden ? 0 : 1,
            circleOpacityTransition: NO_TRANSITION,
          }}
        />
        <SymbolLayer
          id={PHOTO_ID}
          aboveLayerID={CENTER_ID}
          filter={['has', 'iconImage']}
          style={{
            ...POINT_IMAGE_STYLE,
            iconOpacity: hidden ? 0 : 1,
            iconOpacityTransition: NO_TRANSITION,
          }}
        />
        <SymbolLayer
          id={FRAME_ID}
          aboveLayerID={PHOTO_ID}
          filter={['has', 'iconImage']}
          style={{
            iconImage: frameImage,
            iconAnchor: 'bottom',
            iconOffset: [0, FRAME_BOTTOM],
            iconAllowOverlap: true,
            iconIgnorePlacement: true,
            iconOpacity: hidden ? 0 : 1,
            iconOpacityTransition: NO_TRANSITION,
          }}
        />
      </ShapeSource>
    </>
  );
}
