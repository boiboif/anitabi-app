import { AlertCircle, Camera, Flag, Locate, ScanLine, X } from '@/components/icons';
import PointImage from '@/components/point/point-image';
import WalkIcon from '@/components/point/walk-icon';
import { StrictButton as Button } from '@/components/ui/strict-button';
import {
  openWalkingSettings,
  StepIcon,
  WalkingDestination,
  walkingCardShadow,
  walkingDistance,
  walkingDuration,
  walkingErrorMessage,
  type WalkingPoint,
} from '@/components/walking/walking-preview';
import type { WalkingGuidance } from '@/hooks/use-walking-guidance';
import type { WalkingStep } from '@/services/walking-directions';
import type { WalkingProgress } from '@/utils/walking-progress';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, useWindowDimensions } from 'react-native';
import type { EdgeInsets } from 'react-native-safe-area-context';
import { Text, View, XStack, YStack } from 'tamagui';

type Props = {
  guidance: WalkingGuidance;
  resolved: WalkingPoint;
  title: string;
  insets: EdgeInsets;
  bottom: number;
  following: boolean;
  onOverview: () => void;
  onResume: () => void;
  onRetry: () => void;
  onEnd: () => void;
  onClose: () => void;
  onCamera: () => void;
  onHeightChange: (height: number) => void;
  onTopHeightChange: (height: number) => void;
};

function turnAction(t: TFunction, step: WalkingStep) {
  if (step.type === 'arrive') return t('walking.routeEnd');
  // Specialized maneuvers such as stairs and roundabouts need the full instruction.
  if (!['turn', 'continue', 'fork', 'end of road'].includes(step.type)) return;
  switch (step.modifier) {
    case 'sharp left':
    case 'left':
      return step.type === 'fork' ? t('walking.bearLeft') : t('walking.left');
    case 'sharp right':
    case 'right':
      return step.type === 'fork' ? t('walking.bearRight') : t('walking.right');
    case 'slight left':
      return t('walking.bearLeft');
    case 'slight right':
      return t('walking.bearRight');
    case 'uturn':
      return t('walking.uturn');
    case 'straight':
      return t('walking.straight');
    default:
      return;
  }
}

function GuidanceCue({ guidance }: Pick<Props, 'guidance'>) {
  const { t } = useTranslation();
  const { status, route, error, distanceToStart } = guidance;
  const approachingStart = status === 'approachingStart';
  const progress = status === 'active' ? guidance.progress : undefined;
  const atRoadEnd = progress?.approachingDestination;
  const step = progress && !atRoadEnd ? route.steps[progress.nextStepIndex] : undefined;
  const after = step && progress && step.type !== 'arrive' ? route.steps[progress.nextStepIndex + 1] : undefined;
  let title: string;
  let detail: string | undefined;
  if (approachingStart) {
    title = t('walking.approachStart');
    if (distanceToStart != null) {
      detail = t('walking.startDistance', { distance: walkingDistance(t, distanceToStart) });
    }
  } else if (atRoadEnd) {
    title = t('walking.findSpot');
    detail = t('walking.directDistance', { distance: walkingDistance(t, progress.remainingDistance) });
  } else if (step && progress) {
    const action = turnAction(t, step);
    if (progress.distanceToStep > 5) {
      title = t('walking.inDistance', {
        distance: walkingDistance(t, progress.distanceToStep),
        action: action ?? step.instruction,
      });
    } else if (step.type === 'arrive') {
      title = t('walking.nearEnd');
    } else {
      title = action ? t('walking.now', { action }) : step.instruction;
    }
    // An "arrive" instruction may say the user has already arrived while they
    // are still walking the last segment to a snapped road endpoint.
    if (step.type !== 'arrive' && action && step.instruction !== action) detail = step.instruction;
  } else if (status === 'error') {
    title = t('walking.paused');
    detail = error === 'offRoute' ? t('walking.offRoute') : walkingErrorMessage(t, error ?? 'service');
  } else if (status === 'weak') {
    title = t('walking.weak');
    detail = t('walking.weakHint');
  } else if (status === 'rerouting') {
    title = t('walking.rerouting');
    detail = t('walking.reroutingHint');
  } else {
    title = t('walking.locating');
  }
  const warn = status === 'weak' || status === 'error';
  return (
    <YStack bg="background" rounded={16} boxShadow={walkingCardShadow}>
      <XStack items="center" gap="3" p="3">
        <View w={48} h={48} rounded={13} bg={warn ? 'orange-10' : 'primary'} items="center" justify="center">
          {approachingStart ? (
            <WalkIcon size={30} color="white" />
          ) : step ? (
            <StepIcon step={step} size={32} inverse />
          ) : atRoadEnd ? (
            <Flag size={26} color="white" />
          ) : warn ? (
            <AlertCircle size={26} color="white" />
          ) : (
            <ActivityIndicator color="white" />
          )}
        </View>
        <YStack
          flex={1}
          minW={0}
          gap="0-5"
          accessible
          accessibilityLiveRegion={progress || approachingStart ? 'none' : 'polite'}
        >
          <Text
            fontSize="heading"
            fontVariant={['tabular-nums']}
            fontWeight="700"
            color="color-12"
            numberOfLines={2}
            adjustsFontSizeToFit
            minimumFontScale={0.7}
          >
            {title}
          </Text>
          {!!detail && (
            <Text fontSize="footnote" color="color-11" numberOfLines={status === 'error' ? 3 : 2}>
              {detail}
            </Text>
          )}
        </YStack>
      </XStack>
      {step && after && (
        <XStack
          items="center"
          gap="2"
          px="3"
          py="2"
          bg="tabBarIndicator"
          borderBottomLeftRadius={16}
          borderBottomRightRadius={16}
        >
          <Text color="color-11" fontSize="footnote">
            {t('walking.next')}
          </Text>
          <StepIcon step={after} size={17} />
          <Text flex={1} fontSize="footnote" fontWeight="600" color="color-12" numberOfLines={2}>
            {t('walking.inDistance', {
              distance: walkingDistance(t, step.distance),
              action: turnAction(t, after) ?? after.instruction,
            })}
          </Text>
        </XStack>
      )}
    </YStack>
  );
}

function JourneyStats({ progress }: { progress: WalkingProgress }) {
  const { t } = useTranslation();
  if (progress.timestamp === undefined) return null;
  const arrival = new Date(progress.timestamp + progress.remainingDuration * 1000);
  const time = [arrival.getHours(), arrival.getMinutes()].map((n) => String(n).padStart(2, '0')).join(':');
  return (
    <>
      <View h={3} rounded={2} bg="color-4" overflow="hidden">
        <View h="100%" bg="primary" w={`${100 * progress.fraction}%`} />
      </View>
      <XStack items="center" gap="1" justify="space-between">
        <Text fontSize="subtitle" fontWeight="600" color="color-12" shrink={1} numberOfLines={1} adjustsFontSizeToFit>
          {walkingDuration(t, progress.remainingDuration)}
        </Text>
        <View bg="color-4" w={1} h={13} />
        <Text fontSize="subtitle" fontWeight="600" color="color-12" shrink={1} numberOfLines={1} adjustsFontSizeToFit>
          {walkingDistance(t, progress.remainingDistance)}
        </Text>
        <View bg="color-4" w={1} h={13} />
        <Text fontSize="subtitle" fontWeight="600" color="color-12" shrink={1} numberOfLines={1} adjustsFontSizeToFit>
          {t('walking.eta', { time })}
        </Text>
      </XStack>
    </>
  );
}

export default function WalkingGuidanceCard({
  guidance,
  resolved,
  title,
  insets,
  bottom,
  following,
  onOverview,
  onResume,
  onRetry,
  onEnd,
  onClose,
  onCamera,
  onHeightChange,
  onTopHeightChange,
}: Props) {
  const { t } = useTranslation();
  const { height } = useWindowDimensions();
  const { status, progress, error } = guidance;
  const left = insets.left + 13;
  const right = insets.right + 13;
  const arrived = status === 'arrived';
  const showStats = status === 'active' && progress && !progress.approachingDestination;
  const showControls = !arrived && status !== 'error';
  return (
    <>
      <YStack
        position="absolute"
        l={left}
        r={right}
        t={insets.top + 8}
        z={30}
        onLayout={(event) => onTopHeightChange(Math.ceil(event.nativeEvent.layout.height))}
      >
        {!arrived && <GuidanceCue guidance={guidance} />}
      </YStack>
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
        {showControls && (
          <Button
            size="lg"
            self="flex-end"
            px="3"
            rounded={22}
            theme={null}
            bg="background"
            boxShadow={walkingCardShadow}
            color="color-12"
            fontSize="footnote"
            fontWeight="600"
            icon={following ? <ScanLine size={18} color="primary" /> : <Locate size={18} color="primary" />}
            onPress={following ? onOverview : onResume}
          >
            {following ? t('walking.overview') : t('walking.resume')}
          </Button>
        )}
        <YStack bg="background" rounded={16} px="3" py="2-5" gap="2-5" boxShadow={walkingCardShadow}>
          {arrived ? (
            <>
              <XStack items="center" gap="2">
                <YStack flex={1} minW={0} gap="0-5" accessibilityLiveRegion="polite">
                  <Text numberOfLines={1} fontSize="subtitle" color="color-12" fontWeight="700">
                    {title}
                  </Text>
                  <Text fontSize="footnote" color="color-11">
                    {t('walking.arrived')}
                  </Text>
                </YStack>
                <Button
                  size="lg"
                  circular
                  variant="quiet"
                  aria-label={resolved.planIndex == null ? t('walking.homeBack') : t('walking.back')}
                  icon={<X size={22} color="color-11" />}
                  onPress={onClose}
                />
              </XStack>
              <PointImage
                image={resolved.point.image}
                cover={resolved.bangumi.cover}
                title={title}
                rounded={10}
                previewBorderRadius={10}
                h={Math.min(152, height * 0.22)}
                w="100%"
              />
              <Button
                size="lg"
                bg="primary"
                color="white"
                fontWeight="600"
                icon={<Camera size={19} color="white" />}
                onPress={onCamera}
              >
                {t('compareShot')}
              </Button>
            </>
          ) : (
            <>
              <XStack items="center" gap="2-5" flexWrap="wrap" justify="flex-end">
                <XStack items="center" gap="2-5" flex={1} minW={184}>
                  <PointImage
                    image={resolved.point.image}
                    cover={resolved.bangumi.cover}
                    title={title}
                    rounded={8}
                    previewBorderRadius={8}
                    w={68}
                    h={45}
                  />
                  <WalkingDestination resolved={resolved} title={title} />
                </XStack>
                <XStack items="center" gap="2" flexWrap="wrap" justify="flex-end">
                  <Button size="lg" px="3" bg="red-3" color="red-10" fontSize="body" onPress={onEnd}>
                    {t('walking.end')}
                  </Button>
                  {status === 'error' && (error === 'permission' || error === 'weakAccuracy') && (
                    <Button
                      size="lg"
                      px="3"
                      variant="quiet"
                      fontSize="footnote"
                      color="primary"
                      onPress={() => openWalkingSettings(t)}
                    >
                      {t('planDistanceOpenSettings')}
                    </Button>
                  )}
                  {status === 'error' && (
                    <Button size="lg" px="3" bg="primary" color="white" fontSize="body" onPress={onRetry}>
                      {t('retry')}
                    </Button>
                  )}
                </XStack>
              </XStack>
              {showStats && <JourneyStats progress={progress} />}
            </>
          )}
        </YStack>
      </YStack>
    </>
  );
}
