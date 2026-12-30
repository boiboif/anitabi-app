import { Flag } from '@/components/icons';
import type { WalkingGuidance } from '@/hooks/use-walking-guidance';
import type { WalkingPreview } from '@/hooks/use-walking-preview';
import { watchWalkingHeading, type WalkingHeading } from '@/services/walking-heading';
import type { MapCoordinate } from '@/utils/map-viewport';
import { WALKING_HALO_RADIUS } from '@/utils/walking-camera';
import {
  CircleLayer,
  Image as MapboxImage,
  Images,
  LineLayer,
  MarkerView,
  ShapeSource,
  SymbolLayer,
} from '@rnmapbox/maps';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Defs, Path, RadialGradient, Stop, Svg } from 'react-native-svg';
import { Text, View, XStack, YStack, useTheme } from 'tamagui';

function line(coordinates: MapCoordinate[]): GeoJSON.LineString {
  return { type: 'LineString', coordinates };
}

// Pre-render north-facing beams once per walk. Less accurate compass readings
// spread over a wider arc. Rotating a symbol leaves its anchor on the blue dot.
const beams = [116, 84, 58].map((width, index) => {
  const angle = (width * Math.PI) / 360;
  const x = 62 * Math.sin(angle);
  const y = 64 - 62 * Math.cos(angle);
  return { name: `walk-beam-${index + 1}`, path: `M64 64 L${64 - x} ${y} A62 62 0 0 1 ${64 + x} ${y} Z` };
});

function WalkingBeamImages() {
  return (
    <Images>
      {beams.map(({ name, path }) => (
        <MapboxImage key={name} name={name}>
          <View w={128} h={128} collapsable={false}>
            <Svg width={128} height={128} viewBox="0 0 128 128">
              <Defs>
                <RadialGradient id={name} cx={64} cy={64} r={62} gradientUnits="userSpaceOnUse">
                  <Stop offset="25%" stopColor="#1677ff" stopOpacity={0.65} />
                  <Stop offset="100%" stopColor="#1677ff" stopOpacity={0} />
                </RadialGradient>
              </Defs>
              <Path d={path} fill={`url(#${name})`} />
            </Svg>
          </View>
        </MapboxImage>
      ))}
    </Images>
  );
}

// ShapeSource supplies sourceID. Compass changes only update this layer, never
// the route match, the card or the camera. Mapbox accounts for map rotation.
function WalkingDirection({ sourceID }: { sourceID?: string }) {
  const [heading, setHeading] = useState<WalkingHeading>();
  useEffect(() => watchWalkingHeading(setHeading), []);
  return (
    <SymbolLayer
      id="walk-direction"
      sourceID={sourceID}
      style={{
        visibility: heading ? 'visible' : 'none',
        iconImage: beams[(heading?.accuracy ?? 1) - 1].name,
        iconRotate: heading?.degrees ?? 0,
        iconRotationAlignment: 'map',
        iconPitchAlignment: 'viewport',
        iconAllowOverlap: true,
        iconIgnorePlacement: true,
        iconKeepUpright: false,
      }}
    />
  );
}

type Props = {
  preview: WalkingPreview;
  title: string;
  guidance?: WalkingGuidance;
};

export default function WalkingLayer({ preview, title, guidance }: Props) {
  const { t } = useTranslation();
  const color = useTheme().primary.val;
  if (preview.phase !== 'ready') return null;
  const { stepIndex, origin, destination } = preview;
  const route = guidance?.route ?? preview.route;
  const approachingStart = guidance?.status === 'approachingStart';
  const startMarker = approachingStart ? route.coordinates[0] : !guidance ? origin : undefined;
  const step = !guidance && stepIndex !== null ? route.steps[stepIndex] : null;
  const progress = guidance?.status === 'active' ? guidance.progress : undefined;
  const turn = progress && !progress.approachingDestination ? route.steps[progress.nextStepIndex] : step;
  // Split at the projection, including the partial segment in both strokes.
  // An unreliable fix must never paint an obsolete path as an active instruction.
  const split = progress && !progress.approachingDestination;
  const remaining = split
    ? [progress.coordinate, ...route.coordinates.slice(progress.segmentIndex + 1)]
    : route.coordinates;
  const dimmed = !!step || (!!guidance && !split && !approachingStart);

  return (
    <>
      <ShapeSource id="walk-route" shape={line(remaining)}>
        <LineLayer
          id="walk-casing"
          style={{ lineWidth: 10, lineColor: '#ffffff', lineCap: 'round', lineJoin: 'round' }}
        />
        <LineLayer
          id="walk-line"
          style={{ lineWidth: 6, lineColor: dimmed ? '#a1a9ba' : color, lineCap: 'round', lineJoin: 'round' }}
        />
        <SymbolLayer
          id="walk-arrows"
          style={{
            symbolPlacement: 'line',
            visibility: guidance && dimmed ? 'none' : 'visible',
            symbolSpacing: 64,
            textField: '›',
            textSize: 12,
            // Center the chevron on the stroke instead of aligning its font baseline.
            textOffset: [0, -0.1],
            textColor: '#ffffff',
            textKeepUpright: false,
            textAllowOverlap: true,
            textIgnorePlacement: true,
            textRotationAlignment: 'map',
          }}
        />
      </ShapeSource>
      {split && progress.offset > 0 && (
        <ShapeSource
          id="walk-completed"
          shape={line([...route.coordinates.slice(0, progress.segmentIndex + 1), progress.coordinate])}
        >
          <LineLayer
            id="walk-completed-line"
            belowLayerID="walk-casing"
            style={{ lineWidth: 6, lineColor: '#a1a9ba', lineCap: 'round', lineJoin: 'round' }}
          />
        </ShapeSource>
      )}
      {step && (
        <ShapeSource id="walk-step" shape={line(step.coordinates)}>
          <LineLayer
            id="walk-highlight"
            style={{ lineWidth: 7, lineColor: color, lineCap: 'round', lineJoin: 'round' }}
          />
        </ShapeSource>
      )}
      {turn && (!guidance || turn.type !== 'arrive') && (
        <ShapeSource id="walk-turn" shape={{ type: 'Point', coordinates: turn.coordinates[0] }}>
          <CircleLayer
            id="walk-turn-dot"
            aboveLayerID={guidance ? 'walk-arrows' : undefined}
            style={{ circleRadius: 5, circleStrokeWidth: 3, circleColor: '#ffffff', circleStrokeColor: color }}
          />
        </ShapeSource>
      )}
      {approachingStart && guidance.position && (
        <ShapeSource id="walk-approach" shape={line([guidance.position, route.coordinates[0]])}>
          <LineLayer
            id="walk-approach-line"
            belowLayerID="walk-casing"
            style={{ lineWidth: 3, lineColor: '#1677ff', lineDasharray: [1, 2], lineCap: 'round' }}
          />
        </ShapeSource>
      )}
      {startMarker && (
        <MarkerView coordinate={startMarker} anchor={{ x: 0.5, y: 9 / 44 }} allowOverlap allowOverlapWithPuck>
          <YStack h={44} items="center" pointerEvents="none" gap="0-5">
            <View
              w={18}
              h={18}
              rounded={9}
              bg={approachingStart ? 'primary' : '#1677ff'}
              borderWidth={3}
              borderColor="white"
            />
            <Text fontSize="caption" fontWeight="600" color="color-12" bg="background" px="1-5" py="0-5" rounded={6}>
              {t('walking.origin')}
            </Text>
          </YStack>
        </MarkerView>
      )}
      {guidance && guidance.status !== 'arrived' && <WalkingBeamImages />}
      {guidance?.position && guidance.status !== 'arrived' && (
        <ShapeSource id="walk-position" shape={{ type: 'Point', coordinates: guidance.position }}>
          <WalkingDirection />
          <CircleLayer
            id="walk-accuracy-ring"
            style={{ circleRadius: WALKING_HALO_RADIUS, circleColor: '#1677ff', circleOpacity: 0.16 }}
          />
          <CircleLayer
            id="walk-position-dot"
            style={{ circleRadius: 10, circleColor: '#1677ff', circleStrokeColor: '#ffffff', circleStrokeWidth: 2 }}
          />
        </ShapeSource>
      )}
      <MarkerView coordinate={destination} anchor={{ x: 0.5, y: 44 / 50 }} allowOverlap allowOverlapWithPuck>
        <YStack h={50} items="center" pointerEvents="none">
          <XStack bg="primary" h={28} rounded={14} px="2" items="center" gap="1">
            <Flag size={14} color="background" strokeWidth={2.5} />
            <Text maxW={108} numberOfLines={1} fontSize="caption" fontWeight="700" color="background">
              {title}
            </Text>
          </XStack>
          <View bg="primary" w={3} h={10} />
          <View w={12} h={12} rounded={6} bg="primary" borderColor="white" borderWidth={2} />
        </YStack>
      </MarkerView>
    </>
  );
}
