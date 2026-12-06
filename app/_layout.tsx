import { ThemeProvider } from '@react-navigation/native';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { PaperProvider } from 'react-native-paper';
import 'react-native-reanimated';

import FaceCheckModal from '@/components/FaceCheckModal';
import { CombinedDarkTheme, CombinedLightTheme } from '@/constants/theme';
import { ThemePreferenceProvider, useThemePreference } from '@/lib/themePreference';
import { startProgressSync } from '@/lib/progressSync';
import { flushOfflineQueue } from '@/lib/sessionService';
import { useEffect } from 'react';
import { AppState } from 'react-native';

// Keep the launch screen (app icon on dark) up briefly so it is seen on every start,
// instead of flashing past; hidden from RootLayout below
const SPLASH_MIN_MS = 1200;
const launchedAt = Date.now();
SplashScreen.preventAutoHideAsync().catch(() => undefined);
SplashScreen.setOptions({ duration: 300, fade: true });

export const unstable_settings = {
  initialRouteName: 'index',
};

function ThemedApp() {
  const { scheme } = useThemePreference();
  const theme = scheme === 'dark' ? CombinedDarkTheme : CombinedLightTheme;

  return (
    <PaperProvider theme={theme}>
      <ThemeProvider value={theme}>
        <Stack screenOptions={{ headerShown: false }}>
          <Stack.Screen name="index" />
          <Stack.Screen name="athlete-sign-in" />
          <Stack.Screen name="athlete-register" />
          <Stack.Screen name="athlete-forgot-password" />
          <Stack.Screen name="coach-sign-in" />
          <Stack.Screen name="coach-register" />
          <Stack.Screen name="coach-forgot-password" />
          <Stack.Screen name="reset-password" />
          <Stack.Screen name="verify-email" />
          <Stack.Screen name="athlete" />
          <Stack.Screen name="coach" />
        </Stack>
        <StatusBar style="auto" />
        <FaceCheckModal />
      </ThemeProvider>
    </PaperProvider>
  );
}

export default function RootLayout() {
  useEffect(() => {
    const t = setTimeout(
      () => SplashScreen.hideAsync().catch(() => undefined),
      Math.max(0, SPLASH_MIN_MS - (Date.now() - launchedAt))
    );
    return () => clearTimeout(t);
  }, []);

  // Offline-first: push queued check-ins / metrics whenever connectivity may have returned.
  useEffect(() => {
    const sync = () => {
      flushOfflineQueue().catch(() => undefined);
    };
    sync();
    const sub = AppState.addEventListener('change', (s) => s === 'active' && sync());
    const timer = setInterval(sync, 30000);
    // Live session progress for the coach (buffered on the phone while offline)
    const stopProgressSync = startProgressSync();
    return () => {
      sub.remove();
      clearInterval(timer);
      stopProgressSync();
    };
  }, []);

  return (
    <ThemePreferenceProvider>
      <ThemedApp />
    </ThemePreferenceProvider>
  );
}
