import { useIsFocused } from 'expo-router';
import { createContext, use, useEffectEvent, useLayoutEffect } from 'react';
import { BackHandler, Platform } from 'react-native';

// The tab layout stays mounted, including when another screen covers the map.
export const HomeWalkingModeContext = createContext<((active: boolean) => void) | null>(null);

export function useHomeWalkingMode(active: boolean, endWalking: () => void) {
  const setWalking = use(HomeWalkingModeContext);
  const focused = useIsFocused();
  const onBack = useEffectEvent(endWalking);

  useLayoutEffect(() => {
    if (!active || !focused) return;
    setWalking?.(true);
    // The home tab is the root screen. Back may exit without removing a route.
    const subscription =
      Platform.OS === 'android'
        ? BackHandler.addEventListener('hardwareBackPress', () => {
            onBack();
            return true;
          })
        : null;
    return () => {
      subscription?.remove();
      setWalking?.(false);
    };
  }, [active, focused, setWalking]);
}
