import PlanPickerProvider from '@/components/plan/plan-picker-provider';
import { AppUpdateManagerContext } from '@/hooks/use-app-update-manager';
import { useAppUpdates } from '@/hooks/use-app-updates';
import { useUpdateTestReporter } from '@/hooks/use-update-test-reporter';
import i18n, { resolveLanguagePreference } from '@/i18n';
import { Sentry } from '@/services/sentry';
import { useLanguagePreference } from '@/store/use-language-preference';
import { useMapBrowse } from '@/store/use-map-browse';
import { startMapDataRefreshLifecycle, useMapData } from '@/store/use-map-data';
import { usePlans } from '@/store/use-plans';
import { useThemePreference } from '@/store/use-theme-preference';
import tamaguiConfig, { PageBackground } from '@/tamagui.config';
import { Toast } from '@boiboif/react-native-toast';
import { TrueSheetProvider } from '@lodev09/react-native-true-sheet';
import Mapbox from '@rnmapbox/maps';
import Constants from 'expo-constants';
import { useLocales } from 'expo-localization';
import {
  DarkTheme,
  DefaultTheme,
  ErrorBoundary as ExpoErrorBoundary,
  Stack,
  ThemeProvider,
  type ErrorBoundaryProps,
} from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { lazy, Suspense, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, Platform, useColorScheme } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { TamaguiProvider } from 'tamagui';

Toast.config({
  defaultOptions: {
    position: 'center',
  },
});

const MAPBOX_ACCESS_TOKEN = Constants.expoConfig?.extra?.mapboxAccessToken as string | undefined;
const AppUpdateOverlay = lazy(() =>
  import('@/components/app-update-overlay').then(({ AppUpdateOverlay }) => ({ default: AppUpdateOverlay })),
);
const LightNavigationTheme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    background: PageBackground.light,
    card: PageBackground.light,
  },
};
const DarkNavigationTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: PageBackground.dark,
    card: PageBackground.dark,
  },
};

if (MAPBOX_ACCESS_TOKEN) {
  Mapbox.setAccessToken(MAPBOX_ACCESS_TOKEN);
} else {
  console.warn('Missing EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN in .env');
}

function resolveTheme(
  colorScheme: ReturnType<typeof useColorScheme>,
  preference: 'system' | 'light' | 'dark',
): 'light' | 'dark' {
  return preference === 'system' ? (colorScheme === 'dark' ? 'dark' : 'light') : preference;
}

export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return <ExpoErrorBoundary error={error} retry={retry} />;
}

function RootLayout() {
  const { t } = useTranslation();
  const locales = useLocales();
  const colorScheme = useColorScheme();
  const languagePreference = useLanguagePreference((state) => state.preference);
  const preference = useThemePreference((state) => state.preference);
  const theme = resolveTheme(colorScheme, preference);
  const initializeMapData = useMapData((state) => state.initialize);
  const initializeFirstInstallDemo = usePlans((state) => state.initializeFirstInstallDemo);
  const appUpdates = useAppUpdates();
  useUpdateTestReporter(appUpdates);
  const didFinishInitialLayout = useRef(false);
  const startupMounted = useRef(true);

  useEffect(() => startMapDataRefreshLifecycle(AppState), []);

  useEffect(() => {
    startupMounted.current = true;
    return () => {
      startupMounted.current = false;
    };
  }, []);

  function handleRootLayout() {
    if (!startupMounted.current || didFinishInitialLayout.current) return;
    didFinishInitialLayout.current = true;

    // Show the mounted app before parsing the large cached map payload on JS.
    const startMapData = () => {
      if (!startupMounted.current) return;
      requestAnimationFrame(() => {
        if (!startupMounted.current) return;
        setTimeout(() => {
          if (!startupMounted.current) return;
          void initializeMapData();
          void initializeFirstInstallDemo();
        }, 0);
      });
    };
    void SplashScreen.hideAsync().then(startMapData, startMapData);
  }

  useEffect(() => {
    if (languagePreference !== 'system') return;
    void i18n.changeLanguage(resolveLanguagePreference('system', locales[0]?.languageTag));
  }, [languagePreference, locales]);

  return (
    <SafeAreaProvider>
      <GestureHandlerRootView style={{ flex: 1 }} onLayout={handleRootLayout}>
        <TamaguiProvider config={tamaguiConfig} defaultTheme={theme}>
          <ThemeProvider value={theme === 'dark' ? DarkNavigationTheme : LightNavigationTheme}>
            <TrueSheetProvider>
              <PlanPickerProvider>
                <AppUpdateManagerContext.Provider value={appUpdates}>
                  <StatusBar style={theme === 'dark' ? 'light' : 'dark'} />
                  {(appUpdates.isBinaryUpdateVisible || appUpdates.hotUpdateReady) && (
                    <Suspense fallback={null}>
                      <AppUpdateOverlay manager={appUpdates} />
                    </Suspense>
                  )}
                  <Stack
                    screenOptions={{
                      headerShown: false,
                      // Screens currently lay out below an opaque native header.
                      headerTransparent: false,
                      animation: 'ios_from_right',
                      orientation: 'portrait',
                    }}
                  >
                    <Stack.Screen
                      name="(tabs)"
                      listeners={({ navigation }) => ({
                        transitionEnd: ({ data }) => {
                          if (
                            !data.closing &&
                            navigation.isFocused() &&
                            useMapBrowse.getState().isSearchReturnTransitionPending
                          ) {
                            useMapBrowse.setState({ isSearchReturnTransitionPending: false });
                          }
                        },
                      })}
                    />
                    <Stack.Screen
                      name="search"
                      listeners={{
                        focus: () => {
                          if (Platform.OS === 'android') {
                            useMapBrowse.setState({ isSearchReturnTransitionPending: true });
                          }
                        },
                      }}
                    />
                    <Stack.Screen
                      name="pilgrimage-records/index"
                      options={{ headerShown: true, headerTitleAlign: 'center', title: t('pilgrimageRecords') }}
                    />
                    <Stack.Screen
                      name="pilgrimage-records/[pointKey]"
                      options={{ headerShown: true, headerTitleAlign: 'center', title: t('pilgrimageRecords') }}
                    />
                    <Stack.Screen
                      name="pilgrimage-settings"
                      options={{ headerShown: true, headerTitleAlign: 'center', title: t('pilgrimageSettings') }}
                    />
                    <Stack.Screen
                      name="appearance"
                      options={{ headerShown: true, headerTitleAlign: 'center', title: t('appearanceSettings') }}
                    />
                    <Stack.Screen
                      name="dark-mode"
                      options={{
                        headerShown: true,
                        headerTitleAlign: 'center',
                        title: t('darkMode', { defaultValue: '深色模式' }),
                      }}
                    />
                    <Stack.Screen
                      name="language"
                      options={{
                        headerShown: true,
                        headerTitleAlign: 'center',
                        title: t('language', { defaultValue: '语言' }),
                      }}
                    />
                    <Stack.Screen
                      name="data-backup"
                      options={{
                        headerShown: true,
                        headerTitleAlign: 'center',
                        title: t('backupAndRestore'),
                      }}
                    />
                    <Stack.Screen
                      name="about"
                      options={{
                        headerShown: true,
                        headerTitleAlign: 'center',
                        title: t('about', { defaultValue: '关于' }),
                      }}
                    />
                    <Stack.Screen
                      name="open-source-licenses"
                      options={{
                        headerShown: true,
                        headerTitleAlign: 'center',
                        title: t('licenses', { defaultValue: '许可' }),
                      }}
                    />
                    <Stack.Screen
                      name="open-source-license"
                      options={{
                        headerShown: true,
                        headerTitleAlign: 'center',
                        title: t('licenseDetails', { defaultValue: '许可证详情' }),
                      }}
                    />
                    <Stack.Screen
                      name="comparison-camera"
                      options={{
                        gestureEnabled: false,
                      }}
                    />
                  </Stack>
                </AppUpdateManagerContext.Provider>
              </PlanPickerProvider>
            </TrueSheetProvider>
          </ThemeProvider>
        </TamaguiProvider>
      </GestureHandlerRootView>
    </SafeAreaProvider>
  );
}

export default Sentry.wrap(RootLayout);
