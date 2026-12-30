import { ChevronDown, ChevronUp, Flag, ScanLine } from '@/components/icons';
import MapControlSurface from '@/components/map/map-control-surface';
import type { PlanMapResolvedPoint } from '@/components/plan/plan-map-point-types';
import PointImage from '@/components/point/point-image';
import PointNavigationButton from '@/components/point/point-navigation-button';
import WalkIcon from '@/components/point/walk-icon';
import { StrictButton as Button } from '@/components/ui/strict-button';
import type { WalkingPreview } from '@/hooks/use-walking-preview';
import { MAP_CONTROL_HIT_SLOP, MAP_CONTROL_LABELED_ICON_SIZE } from '@/lib/constants';
import { getBangumiTitle } from '@/lib/localized-data';
import { BLOCK_BUTTON_ICON_SIZE } from '@/lib/ui-sizes';
import { WALKING_LIMIT_KM, type WalkingStep } from '@/services/walking-directions';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Alert, FlatList, Linking, Pressable, useWindowDimensions } from 'react-native';
import type { EdgeInsets } from 'react-native-safe-area-context';
import { Path, Svg } from 'react-native-svg';
import { Text, XStack, YStack, useTheme } from 'tamagui';

type Props = {
  preview: WalkingPreview;
  resolved: PlanMapResolvedPoint;
  title: string;
  insets: EdgeInsets;
  bottom: number;
  onClose: () => void;
  onRetry: () => void;
  onStep: (index: number | null) => void;
  onCollapseFocusedStep: () => void;
  onHeightChange: (height: number) => void;
};

const shadow = {
  default: '0 4px 16px rgba(0,0,0,0.22)',
  dark: '0 5px 20px rgba(0,0,0,0.5), 0 0 0 1px rgba(255,255,255,0.1)',
};

function StepIcon({ step }: { step: WalkingStep }) {
  const color = useTheme().primary.val;
  if (step.type === 'arrive') return <Flag size={18} color="primary" />;
  if (step.type === 'depart') return <WalkIcon size={20} color={color} />;
  const turn = step.modifier;
  if (step.type === 'fork' && (turn?.includes('left') || turn?.includes('right'))) {
    const right = turn.includes('right');
    return (
      <Svg
        width={20}
        height={20}
        viewBox="0 0 24 24"
        fill="none"
        stroke={color}
        strokeWidth={2.3}
        strokeLinecap="round"
      >
        <Path d={right ? 'M12 12L4 4' : 'M12 12L20 4'} opacity={0.35} />
        <Path d={right ? 'M12 21v-9l8-8m-7 0h7v7' : 'M12 21v-9L4 4m7 0H4v7'} strokeLinejoin="round" />
      </Svg>
    );
  }
  const path =
    turn === 'uturn'
      ? 'M18 21V10a6 6 0 0 0-12 0v7m-4-4 4 4 4-4'
      : turn?.includes('left')
        ? 'M18 21V11q0-4-4-4H4m5-5L4 7l5 5'
        : turn?.includes('right')
          ? 'M6 21V11q0-4 4-4h10m-5-5 5 5-5 5'
          : 'M12 21V3m-6 6 6-6 6 6';
  return (
    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
      <Path d={path} stroke={color} strokeWidth={2.3} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

function RouteDetails({
  preview,
  onStep,
  onCollapseFocusedStep,
  maxListHeight,
}: Pick<Props, 'onStep' | 'onCollapseFocusedStep'> & {
  preview: Extract<WalkingPreview, { phase: 'ready' }>;
  maxListHeight: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const { t } = useTranslation();
  const { route, stepIndex } = preview;
  const StepChevron = expanded ? ChevronDown : ChevronUp;
  const minutes = Math.max(1, Math.ceil(route.duration / 60));
  const duration = [
    minutes >= 60 ? t('walking.hours', { value: Math.floor(minutes / 60) }) : '',
    minutes % 60 ? t('walking.minutes', { value: minutes % 60 }) : '',
  ]
    .filter(Boolean)
    .join(' ');
  const distance = (meters: number) =>
    meters < 1000
      ? t('walking.meters', { value: Math.round(meters) })
      : t('walking.kilometers', { value: Math.round(meters / 100) / 10 });
  return (
    <>
      <XStack items="center" gap="2">
        <XStack flex={1} flexWrap="wrap" items="center" gap="2">
          <Text fontSize="title" fontWeight="700" color="color-12">
            {duration}
          </Text>
          <Text fontSize="footnote" color="color-11">
            {distance(route.distance)}
          </Text>
        </XStack>
        <Button
          size="md"
          bg="color-2"
          color="primary"
          fontSize="footnote"
          accessibilityState={{ expanded }}
          iconAfter={<StepChevron size={BLOCK_BUTTON_ICON_SIZE} color="primary" />}
          onPress={() => {
            if (expanded && stepIndex !== null) onCollapseFocusedStep();
            setExpanded(!expanded);
          }}
        >
          {expanded ? t('walking.collapse') : t('walking.steps')}
        </Button>
      </XStack>
      {expanded && (
        <YStack maxH={maxListHeight} borderTopWidth={1} borderColor="color-4" pt="1">
          <FlatList
            data={route.steps}
            extraData={stepIndex}
            keyExtractor={(_, index) => String(index)}
            renderItem={({ item, index }) => (
              <XStack
                minH={46}
                py="2"
                px="1-5"
                rounded={7}
                bg={index === stepIndex ? 'color-2' : 'transparent'}
                gap="2"
                items="center"
                accessible
                accessibilityRole="button"
                accessibilityState={{ selected: index === stepIndex }}
                opacity="1 press:0.65"
                onPress={() => onStep(index === stepIndex ? null : index)}
              >
                <StepIcon step={item} />
                <Text
                  flex={1}
                  fontSize="footnote"
                  lineHeight="18px"
                  color={index === stepIndex ? 'primary' : 'color-12'}
                >
                  {item.instruction}
                </Text>
                {item.distance > 0 && (
                  <Text fontSize="caption" color="color-10">
                    {distance(item.distance)}
                  </Text>
                )}
              </XStack>
            )}
          />
        </YStack>
      )}
    </>
  );
}

export default function PlanWalkingPreview({
  preview,
  resolved,
  title,
  insets,
  bottom,
  onClose,
  onRetry,
  onStep,
  onCollapseFocusedStep,
  onHeightChange,
}: Props) {
  const { t, i18n } = useTranslation();
  const { point, bangumi, planIndex } = resolved;
  const ready = preview.phase === 'ready';
  const { height } = useWindowDimensions();
  const theme = useTheme();
  const error = preview.phase === 'error' ? preview.error : null;
  const canNavigate = error && error !== 'invalidCoordinates';
  const left = insets.left + 13;
  const right = insets.right + 13;
  const maxListHeight = Math.max(76, Math.min(height * 0.32, height - insets.top - bottom - 310));
  return (
    <YStack
      position="absolute"
      l={left}
      r={right}
      b={bottom}
      z={30}
      gap="2-5"
      pointerEvents="box-none"
      onLayout={(event) => onHeightChange(Math.ceil(event.nativeEvent.layout.height))}
    >
      {preview.phase === 'ready' && (
        <YStack self="flex-end" p={MAP_CONTROL_HIT_SLOP}>
          <Pressable
            hitSlop={MAP_CONTROL_HIT_SLOP}
            style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
            accessibilityRole="button"
            accessibilityLabel={t('walking.overview')}
            onPress={() => onStep(null)}
          >
            <MapControlSurface>
              <ScanLine size={MAP_CONTROL_LABELED_ICON_SIZE} color="color-11" />
              <Text
                maxW="100%"
                fontSize={9}
                lineHeight="11px"
                fontWeight="600"
                color="color-11"
                text="center"
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.3}
              >
                {t('walking.overview')}
              </Text>
            </MapControlSurface>
          </Pressable>
        </YStack>
      )}
      <YStack bg="background" rounded={16} px="3" py="2-5" gap="2-5" boxShadow={shadow}>
        {!error && (
          <XStack gap="2-5" items="center" accessibilityLiveRegion={ready ? 'none' : 'polite'}>
            {/* Load the destination thumbnail during routing without resizing the loading row. */}
            <PointImage
              image={point.image}
              cover={bangumi.cover}
              title={title}
              previewBorderRadius={8}
              rounded={8}
              w={68}
              h={45}
              position={ready ? 'relative' : 'absolute'}
              opacity={ready ? 1 : 0}
              previewEnabled={ready}
            />
            {ready ? (
              <YStack flex={1} minW={0} gap="0-5">
                <Text fontSize="body" fontWeight="700" color="color-12" numberOfLines={1}>
                  {title}
                </Text>
                <XStack items="center" gap="1">
                  <Text fontSize="caption" color="color-10" shrink={1} numberOfLines={1}>
                    {getBangumiTitle(bangumi, i18n.resolvedLanguage) || t('unknownWork')}
                  </Text>
                  <Text fontSize="caption" color="color-10">
                    · {t('walking.station', { number: planIndex + 1 })}
                  </Text>
                </XStack>
              </YStack>
            ) : (
              <>
                <ActivityIndicator color={theme.primary.val} />
                <YStack flex={1} minW={0}>
                  <Text fontWeight="600" fontSize="body" color="color-12">
                    {t('walking.planning')}
                  </Text>
                  <Text numberOfLines={1} fontSize="caption" color="color-10">
                    {title}
                  </Text>
                </YStack>
                <Button size="md" variant="quiet" fontSize="footnote" color="color-11" onPress={onClose}>
                  {t('cancel')}
                </Button>
              </>
            )}
          </XStack>
        )}
        {error && (
          <>
            <Text fontWeight="700" fontSize="body" numberOfLines={1} color="color-12">
              {title}
            </Text>
            <Text fontSize="footnote" color="color-11" accessibilityRole="alert">
              {error === 'services'
                ? t('planDistanceServicesDisabled')
                : error === 'unavailable'
                  ? t('planDistanceLocationFailed')
                  : t(`walking.${error}`, { limit: WALKING_LIMIT_KM })}
            </Text>
            {canNavigate && (
              <XStack gap="2" items="center" flexWrap="wrap" justify="flex-end">
                <PointNavigationButton point={resolved.point} showLabel onOpened={onClose} />
                {(error === 'permission' || error === 'weakAccuracy') && (
                  <Button
                    size="md"
                    variant="quiet"
                    fontSize="footnote"
                    color="primary"
                    onPress={() =>
                      void Linking.openSettings().catch(() =>
                        Alert.alert(t('locationPermissionDenied'), t('allowLocationAccessInSettingsToUseThisFeature')),
                      )
                    }
                  >
                    {t('planDistanceOpenSettings')}
                  </Button>
                )}
                {error !== 'tooFar' && (
                  <Button size="md" bg="primary" color="white" fontSize="footnote" onPress={onRetry}>
                    {t('retry')}
                  </Button>
                )}
              </XStack>
            )}
          </>
        )}
        {preview.phase === 'ready' && (
          <RouteDetails
            preview={preview}
            onStep={onStep}
            onCollapseFocusedStep={onCollapseFocusedStep}
            maxListHeight={maxListHeight}
          />
        )}
      </YStack>
    </YStack>
  );
}
