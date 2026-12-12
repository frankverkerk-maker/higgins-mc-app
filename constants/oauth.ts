import * as Linking from "expo-linking";
import * as ReactNative from "react-native";

// Extract scheme from bundle ID (last segment timestamp, prefixed with "manus")
// e.g., "space.manus.my.app.t20240115103045" -> "manus20240115103045"
const bundleId = "com.app.higginsmcapp";
const timestamp = bundleId.split(".").pop()?.replace(/^t/, "") ?? "";
const schemeFromBundleId = `manus${timestamp}`;

const env = {
  portal: process.env.EXPO_PUBLIC_OAUTH_PORTAL_URL ?? "",
  server: process.env.EXPO_PUBLIC_OAUTH_SERVER_URL ?? "",
  appId: process.env.EXPO_PUBLIC_APP_ID ?? "",
  ownerId: process.env.EXPO_PUBLIC_OWNER_OPEN_ID ?? "",
  ownerName: process.env.EXPO_PUBLIC_OWNER_NAME ?? "",
  apiBaseUrl: process.env.EXPO_PUBLIC_API_BASE_URL ?? "",
  deepLinkScheme: schemeFromBundleId,
};

export const OAUTH_PORTAL_URL = env.portal;
export const OAUTH_SERVER_URL = env.server;
export const APP_ID = env.appId;
export const OWNER_OPEN_ID = env.ownerId;
export const OWNER_NAME = env.ownerName;
export const API_BASE_URL = env.apiBaseUrl;

/**
 * Get the API base URL, deriving from current hostname if not set.
 * Metro runs on 8081, API server runs on 3000.
 * URL pattern: https://PORT-sandboxid.region.domain
 */
export function getApiBaseUrl(): string {
  // If API_BASE_URL is set, use it
  if (API_BASE_URL) {
    return API_BASE_URL.replace(/\/$/, "");
  }

  // On web, derive from current hostname by replacing port 8081 with 3000
  if (ReactNative.Platform.OS === "web" && typeof window !== "undefined" && window.location) {
    const { protocol, hostname } = window.location;
    // Pattern: 8081-sandboxid.region.domain -> 3000-sandboxid.region.domain
    const apiHostname = hostname.replace(/^8081-/, "3000-");
    if (apiHostname !== hostname) {
      return `${protocol}//${apiHostname}`;
    }
  }

  // On native (iOS/Android), also replace 8081 with 3000 for tunnel URLs
  // This handles Expo Go on devices that connect via the Manus tunnel
  if (ReactNative.Platform.OS !== "web") {
    // In Expo Go, the app can access the tunnel URL from the debugger host
    // We need to replace 8081 (Metro) with 3000 (API server)
    try {
      const debuggerHost = (global as any).__DEV__ ? (global as any).debuggerHost : null;
      if (debuggerHost && typeof debuggerHost === "string") {
        // Pattern: 8081-sandboxid.region.domain:port -> 3000-sandboxid.region.domain
        const apiHost = debuggerHost.replace(/^8081-/, "3000-").replace(/:[0-9]+$/, "");
        if (apiHost !== debuggerHost.replace(/:[0-9]+$/, "")) {
          return `https://${apiHost}`;
        }
      }
    } catch (_) {
      // Ignore errors, fall through to empty string
    }
  }

  // Fallback to empty (will use relative URL)
  return "";
}

export const SESSION_TOKEN_KEY = "app_session_token";
export const USER_INFO_KEY = "manus-runtime-user-info";

/**
 * Get the redirect URI for OAuth callback.
 * - Web: uses API server callback endpoint
 * - Native: uses deep link scheme
 */
export const getRedirectUri = () => {
  if (ReactNative.Platform.OS === "web") {
    return `${getApiBaseUrl()}/api/oauth/callback`;
  } else {
    // Expo Go hostUri/createURL can change this into a triple-slash or exp URL.
    // OAuth uses only the exact callback of the existing registered app scheme.
    return `${env.deepLinkScheme}://oauth/callback`;
  }
};

export const getLoginUrl = async (): Promise<string> => {
  if (ReactNative.Platform.OS === "web") {
    // Navigate instead of fetch: the server sets a host-only transaction cookie.
    // Published CC must never inherit a stale public-preview API override.
    if (typeof window !== "undefined" && window.location?.hostname === "higginsmc-fzaggof9.manus.space") return "/api/oauth/start";
    const base = getApiBaseUrl();
    return `${base}/api/oauth/start`;
  }
  const { beginNativeOAuth } = await import("../lib/oauth-transaction");
  return beginNativeOAuth(getRedirectUri());
};

/**
 * Start OAuth login flow.
 *
 * On native platforms (iOS/Android), open the system browser directly so
 * the OAuth callback returns via deep link to the app.
 *
 * On web, this simply redirects to the login URL.
 *
 * @returns Always null, the callback is handled via deep link.
 */
export async function startOAuthLogin(): Promise<string | null> {
  const loginUrl = await getLoginUrl();

  if (ReactNative.Platform.OS === "web") {
    // On web, just redirect
    if (typeof window !== "undefined") {
      window.location.href = loginUrl;
    }
    return null;
  }

  const supported = await Linking.canOpenURL(loginUrl);
  if (!supported) {
    console.warn("[OAuth] Cannot open login URL: URL scheme not supported");
    // 可考虑抛出错误或返回错误状态，让调用方处理
    return null;
  }

  try {
    await Linking.openURL(loginUrl);
  } catch (error) {
    console.error("[OAuth] Failed to open login URL");
    // 可考虑抛出错误让调用方处理
  }

  // The OAuth callback will reopen the app via deep link.
  return null;
}
