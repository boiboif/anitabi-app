import { Flag } from '@/components/icons';
import type { WalkingPreview } from '@/hooks/use-walking-preview';
import type { MapCoordinate } from '@/utils/map-viewport';
import { CircleLayer, LineLayer, MarkerView, ShapeSource, SymbolLayer } from '@rnmapbox/maps';
import { useTranslation } from 'react-i18next';
import { Text, View, XStack, YStack, useTheme } from 'tamagui';

function line(coordinates: MapCoordinate[]): GeoJSON.LineString {
  return { type: 'LineString', coordinates };
}

export default function PlanWalkingLayer({ preview, title }: { preview: WalkingPreview; title: string }) {
  const { t } = useTranslation();
  const color = useTheme().primary.val;
  if (preview.phase !== 'ready') return null;
  const { route, stepIndex, origin, destination } = preview;
  const step = stepIndex === null ? null : route.steps[stepIndex];

  return (
    <>
      <ShapeSource id="walk-route" shape={line(route.coordinates)}>
        <LineLayer
          id="walk-casing"
          style={{ lineWidth: 10, lineColor: '#ffffff', lineCap: 'round', lineJoin: 'round' }}
        />
        <LineLayer
          id="walk-line"
          style={{ lineWidth: 6, lineColor: step ? '#a1a9ba' : color, lineCap: 'round', lineJoin: 'round' }}
        />
        <SymbolLayer
          id="walk-arrows"
          style={{
            symbolPlacement: 'line',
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
      {step && (
        <>
          <ShapeSource id="walk-step" shape={line(step.coordinates)}>
            <LineLayer
              id="walk-highlight"
              style={{ lineWidth: 7, lineColor: color, lineCap: 'round', lineJoin: 'round' }}
            />
          </ShapeSource>
          <ShapeSource id="walk-turn" shape={{ type: 'Point', coordinates: step.coordinates[0] }}>
            <CircleLayer
              id="walk-turn-dot"
              style={{ circleRadius: 5, circleStrokeWidth: 3, circleColor: '#ffffff', circleStrokeColor: color }}
            />
          </ShapeSource>
        </>
      )}
      <MarkerView coordinate={origin} anchor={{ x: 0.5, y: 9 / 44 }} allowOverlap allowOverlapWithPuck>
        <YStack h={44} items="center" pointerEvents="none" gap="0-5">
          <View w={18} h={18} rounded={9} bg="#1677ff" borderWidth={3} borderColor="white" />
          <Text fontSize="caption" fontWeight="600" color="color-12" bg="background" px="1-5" py="0-5" rounded={6}>
            {t('walking.origin')}
          </Text>
        </YStack>
      </MarkerView>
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
