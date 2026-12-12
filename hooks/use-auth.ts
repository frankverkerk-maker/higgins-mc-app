import * as Api from "@/lib/_core/api";
import * as Auth from "@/lib/_core/auth";
import { useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";

type UseAuthOptions = { autoFetch?: boolean };

export function useAuth(options?: UseAuthOptions) {
  const { autoFetch = true } = options ?? {};
  const [user, setUser] = useState<Auth.User | null>(null);
  const [loading, setLoading] = useState(autoFetch);
  const [error, setError] = useState<Error | null>(null);
  const mounted = useRef(true);
  const request = useRef(0);
  const logoutFlight = useRef<Promise<{ serverEnded: boolean }> | null>(null);

  const fetchUser = useCallback(async () => {
    const id = ++request.current;
    const generation = Auth.getAuthGeneration();
    const current = () => mounted.current && id === request.current && generation === Auth.getAuthGeneration();
    setLoading(true);
    setError(null);
    try {
      const tokenAvailable = Platform.OS === "web" || !!(await Auth.getSessionToken());
      const verified = tokenAvailable ? await Api.getMe() : null;
      if (!current()) return;
      // Cache or merely present native token is not authentication evidence.
      setUser(verified);
      if (verified) {
        await Auth.setUserInfo(verified);
        if (!current()) await Auth.clearUserInfo();
      } else await Auth.clearUserInfo();
    } catch {
      if (current()) { setUser(null); setError(new Error("APP_AUTH_UNAVAILABLE")); }
    } finally { if (current()) setLoading(false); }
  }, []);

  const logout = useCallback(() => {
    if (logoutFlight.current) return logoutFlight.current;
    Auth.invalidateAuthState();
    const work = (async () => {
      let serverEnded = false;
      try { await Api.logout(); serverEnded = true; } catch { /* Label local-only logout honestly. */ }
      const results = await Promise.allSettled([Auth.removeSessionToken(), Auth.clearUserInfo()]);
      if (mounted.current) { setUser(null); setLoading(false); setError(null); }
      if (results.some(result => result.status === "rejected")) throw new Error("APP_LOCAL_LOGOUT_INCOMPLETE");
      return { serverEnded };
    })();
    logoutFlight.current = work;
    void work.finally(() => { logoutFlight.current = null; }).catch(() => {});
    return work;
  }, []);

  useEffect(() => {
    mounted.current = true;
    const unsubscribe = Auth.subscribeAuthChanges(() => {
      ++request.current;
      if (mounted.current) { setUser(null); setLoading(false); setError(null); }
    });
    if (autoFetch) void fetchUser();
    else setLoading(false);
    return () => { mounted.current = false; ++request.current; unsubscribe(); };
  }, [autoFetch, fetchUser]);

  return { user, loading, error, isAuthenticated: Boolean(user), refresh: fetchUser, logout };
}
