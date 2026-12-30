import { Circle, Path, Svg } from 'react-native-svg';

export default function WalkIcon({ size = 25, color }: { size?: number; color: string }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Circle cx={14} cy={4} r={1.75} />
      <Path d="m5 13 2-4 5-2 3 4 4 1M12 7l-2 7 5 3 2 5M10 14l-1 4-4 4" />
    </Svg>
  );
}
