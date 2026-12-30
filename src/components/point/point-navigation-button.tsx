import { buildWalkingNavigationUrl } from '@/lib/pilgrimage-navigation';
import { BLOCK_BUTTON_ICON_SIZE } from '@/lib/ui-sizes';
import type { Point } from '@/services/types';
import { usePilgrimagePreferences } from '@/store/use-pilgrimage-preferences';
import { Navigation } from '@/components/icons';
import WalkIcon from '@/components/point/walk-icon';
import { StrictButton as Button } from '@/components/ui/strict-button';
import { useRef } from 'react';
import type { GestureResponderEvent } from 'react-native';
import { Alert, Linking, Platform, Pressable } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Text, useTheme, View, XStack } from 'tamagui';

type Props = (
  | { point: Point; mapCoordinate?: never; onPreviewWalk?: () => void }
  | { point?: never; mapCoordinate: [number, number]; onPreviewWalk?: never }
) & {
  compact?: boolean;
  compactSize?: number;
  bare?: boolean;
  showLabel?: boolean;
  onOpened?: () => void;
};

export default function PointNavigationButton({
  point,
  mapCoordinate,
  compact = false,
  compactSize = 30,
  bare = false,
  showLabel = false,
  onPreviewWalk,
  onOpened,
}: Props) {
  const { t } = useTranslation();
  const theme = useTheme();
  const navigationMap = usePilgrimagePreferences((state) => state.navigationMap);
  const mapName = t(navigationMap);
  const opening = useRef(false);

  const openNavigation = async (event: GestureResponderEvent) => {
    event.stopPropagation();
    if (opening.current) return;
    opening.current = true;
    try {
      const url = buildWalkingNavigationUrl(
        navigationMap,
        point ? point.geo : mapCoordinate,
        Platform.OS,
        point ? 'point' : 'map',
      );
      await Linking.openURL(url);
    } catch {
      Alert.alert(t('couldNotOpenNavigation'), t('pleaseInstallMapOrChangeNavigationSettings', { map: mapName }));
      return;
    } finally {
      opening.current = false;
    }
    onOpened?.();
  };

  if (onPreviewWalk) {
    return (
      <XStack
        w={compact ? 88 : '32%'}
        minW={compact ? undefined : 96}
        maxW={112}
        h={compact ? compactSize : 44}
        ml={compact ? '2' : '1'}
        items="center"
      >
        {/* Keep both touch targets full height while the background sits inside the action row. */}
        <View
          position="absolute"
          l={0}
          r={0}
          t="1"
          b="1"
          rounded={7}
          bg="primary"
          items="center"
          justify="center"
          pointerEvents="none"
        >
          <View w={1} h={compact ? 16 : 18} bg="background" opacity={0.46} />
        </View>
        <View
          flex={1}
          h="100%"
          items="center"
          justify="center"
          opacity="1 press:0.65"
          accessible
          accessibilityRole="button"
          accessibilityLabel={t('walking.preview')}
          onPress={(event) => {
            event.stopPropagation();
            onPreviewWalk();
          }}
        >
          <WalkIcon size={compact ? 20 : 22} color={theme.background.val} />
        </View>
        <View
          flex={1}
          h="100%"
          items="center"
          justify="center"
          opacity="1 press:0.65"
          accessible
          accessibilityRole="button"
          accessibilityLabel={t('walking.external', { map: mapName })}
          onPress={openNavigation}
        >
          <Navigation size={compact ? 18 : 20} color="background" />
        </View>
      </XStack>
    );
  }

  if (showLabel && !compact && !bare) {
    return (
      <Button
        size="md"
        bg="color-2"
        color="primary"
        fontSize="footnote"
        iconAfter={<Navigation size={BLOCK_BUTTON_ICON_SIZE} color="primary" />}
        aria-label={t('navigateWithMap', { map: mapName })}
        onPress={openNavigation}
      >
        {t('navigationAction')}
      </Button>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('navigateWithMap', { map: mapName })}
      hitSlop={8}
      onPress={openNavigation}
      style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
    >
      <View
        w={showLabel ? undefined : compact ? compactSize : 36}
        h={compact ? compactSize - (showLabel ? 4 : 0) : 36}
        px={showLabel ? '2-5' : undefined}
        rounded={26}
        bg={bare ? 'transparent' : 'color-2'}
        flexDirection="row"
        gap="0-5"
        items="center"
        justify="center"
      >
        {showLabel ? (
          <Text fontSize="caption" color="primary">
            {t('navigationAction')}
          </Text>
        ) : null}
        <Navigation size={compact ? compactSize * (bare ? 0.58 : 0.5) : 18} color="primary" />
      </View>
    </Pressable>
  );
}
