import ComparisonCameraButton from '@/components/comparison-camera/comparison-camera-button';
import AddToPlanButton from '@/components/point/add-to-plan-button';
import PointNavigationButton from '@/components/point/point-navigation-button';
import type { Bangumi, Point } from '@/services/types';
import { XStack } from 'tamagui';

type Props = {
  point: Point;
  bangumi: Bangumi;
  initialReferenceUri?: string;
  showAddToPlan?: boolean;
  showCamera?: boolean;
  showNavigation?: boolean;
  onPreviewWalk?: () => void;
  size?: number;
};

export default function PointCardActions({
  point,
  bangumi,
  initialReferenceUri,
  showAddToPlan = true,
  showCamera = false,
  showNavigation = false,
  onPreviewWalk,
  size = 36,
}: Props) {
  if (!showAddToPlan && !showCamera && !showNavigation) return null;

  return (
    <XStack justify="flex-end" items="center" gap="px">
      {showAddToPlan ? <AddToPlanButton bare point={point} bangumi={bangumi} size={size} /> : null}
      {showCamera ? (
        <ComparisonCameraButton
          bare
          point={point}
          bangumi={bangumi}
          initialReferenceUri={initialReferenceUri}
          compact
          compactSize={size}
        />
      ) : null}
      {showNavigation ? (
        <PointNavigationButton bare point={point} compact compactSize={size} onPreviewWalk={onPreviewWalk} />
      ) : null}
    </XStack>
  );
}
