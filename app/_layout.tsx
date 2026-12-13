import "@/global.css";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useState } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import "react-native-reanimated";
import { Platform } from "react-native";
import "@/lib/_core/nativewind-pressable";
import { ThemeProvider } from "@/lib/theme-provider";
import {
  SafeAreaFrameContext,
  SafeAreaInsetsContext,
  SafeAreaProvider,
  initialWindowMetrics,
} from "react-native-safe-area-context";
import type { EdgeInsets, Metrics, Rect } from "react-native-safe-area-context";

import { OwnerQueryBoundary } from "@/components/owner-query-boundary";
import { initManusRuntime, subscribeSafeAreaInsets } from "@/lib/_core/manus-runtime";
import { SplashAnimation } from "@/components/splash-animation";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { USER_NAME_KEY } from "@/app/onboarding";
import { usePushNotifications } from "@/hooks/use-push-notifications";
import { useSiriShortcuts } from "@/hooks/use-siri-shortcuts";
import { LanguageProvider } from "@/lib/language-provider";
import { EditionProvider } from "@/lib/edition-provider";
import { ChatUnreadProvider } from "@/lib/chat-unread-provider";

const DEFAULT_WEB_INSETS: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };
const DEFAULT_WEB_FRAME: Rect = { x: 0, y: 0, width: 0, height: 0 };

export const unstable_settings = {
  anchor: "(tabs)",
};

// Inner component — inside tRPC provider zodat usePushNotifications de tRPC client kan gebruiken
function AppWithPush() {
  usePushNotifications();
  useSiriShortcuts();
  return null;
}

export default function RootLayout() {
  const initialInsets = initialWindowMetrics?.insets ?? DEFAULT_WEB_INSETS;
  const initialFrame = initialWindowMetrics?.frame ?? DEFAULT_WEB_FRAME;

  const [insets, setInsets] = useState<EdgeInsets>(initialInsets);
  const [frame, setFrame] = useState<Rect>(initialFrame);
  const [showSplash, setShowSplash] = useState(Platform.OS !== "web");
  const [onboardingChecked, setOnboardingChecked] = useState(false);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(USER_NAME_KEY).then((name) => {
      if (active) setNeedsOnboarding(!name);
    }).catch(() => {
      if (active) setNeedsOnboarding(true);
    }).finally(() => { if (active) setOnboardingChecked(true); });
    return () => { active = false; };
  }, []);

  // Initialize Manus runtime for cookie injection from parent container
  useEffect(() => {
    initManusRuntime();
  }, []);

  const handleSafeAreaUpdate = useCallback((metrics: Metrics) => {
    setInsets(metrics.insets);
    setFrame(metrics.frame);
  }, []);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const unsubscribe = subscribeSafeAreaInsets(handleSafeAreaUpdate);
    return () => unsubscribe();
  }, [handleSafeAreaUpdate]);

  // Create clients once and reuse them
  // Ensure minimum 8px padding for top and bottom on mobile
  const providerInitialMetrics = useMemo(() => {
    const metrics = initialWindowMetrics ?? { insets: initialInsets, frame: initialFrame };
    return {
      ...metrics,
      insets: {
        ...metrics.insets,
        top: Math.max(metrics.insets.top, 16),
        bottom: Math.max(metrics.insets.bottom, 12),
      },
    };
  }, [initialInsets, initialFrame]);

  const content = (
    <GestureHandlerRootView style={{ flex: 1 }}>
      {showSplash && <SplashAnimation onFinished={() => setShowSplash(false)} />}
        <OwnerQueryBoundary>
          <ChatUnreadProvider>
            <AppWithPush />
          {/* Don't render navigation until we know if onboarding is needed (prevents flash) */}
          {onboardingChecked && (
            <Stack screenOptions={{ headerShown: false }} initialRouteName={needsOnboarding ? "onboarding" : "(tabs)"}>
              <Stack.Screen name="(tabs)" />
              <Stack.Screen name="onboarding" />
              <Stack.Screen name="oauth/callback" />
            </Stack>
          )}
          <StatusBar style="auto" />
        </ChatUnreadProvider>
      </OwnerQueryBoundary>
    </GestureHandlerRootView>
  );

  const shouldOverrideSafeArea = Platform.OS === "web";

  if (shouldOverrideSafeArea) {
    return (
      <LanguageProvider>
        <EditionProvider>
            <ThemeProvider>
              <SafeAreaProvider initialMetrics={providerInitialMetrics}>
                <SafeAreaFrameContext.Provider value={frame}>
                  <SafeAreaInsetsContext.Provider value={insets}>
                    {content}
                  </SafeAreaInsetsContext.Provider>
                </SafeAreaFrameContext.Provider>
              </SafeAreaProvider>
            </ThemeProvider>
        </EditionProvider>
      </LanguageProvider>
    );
  }

  return (
    <LanguageProvider>
      <EditionProvider>
          <ThemeProvider>
            <SafeAreaProvider initialMetrics={providerInitialMetrics}>{content}</SafeAreaProvider>
          </ThemeProvider>
      </EditionProvider>
    </LanguageProvider>
  );
}
