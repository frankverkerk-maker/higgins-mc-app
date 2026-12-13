"use client";
import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  Platform,
  Pressable,
  Animated,
  useWindowDimensions,
  Linking,
} from "react-native";
import { useRouter } from "expo-router";
import { ScreenContainer } from "@/components/screen-container";
import { HigginsAvatar } from "@/components/higgins-avatar";
import { LanguageSwitcher } from "@/components/language-switcher";
import { AppBackground } from "@/components/app-background";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Haptics from "expo-haptics";
import { USER_NAME_KEY } from "@/app/onboarding";
import { trpc } from "@/lib/trpc";
import { useLanguage } from "@/lib/language-provider";
import { mobileLayout } from "@/lib/mobile-layout";
import { commandSession } from "@/lib/command-task-runtime";
import { ApprovalAttemptJournal } from "@/lib/approval-attempt-journal";
import { getOwnerSessionEpoch, useOwnerSessionEpoch } from "@/lib/owner-session-epoch";
import { useSystemReducedMotion } from "@/hooks/use-system-reduced-motion";
import {
  commandHomeCopy, commandWeatherIcon, commandChatPrefill, isCommandAuthError, parseCommandApprovals,
  parseCommandMorningBrief, parseCommandDailyBrief, readCommandCloudHealth, performCommandApproval, reconcileCommandApprovals,
  type CommandApproval as Approval, type ApprovalOutcome, type CloudReachability,
} from "../../lib/command-home-state";

// ─── Design tokens ────────────────────────────────────────────────────────────
const C = {
  bg:        "#0A0C0E",
  surface:   "#111418",
  surface2:  "#161B21",
  border:    "#1E2530",
  cyan:      "#00D4D4",
  cyanDim:   "rgba(0,212,212,0.15)",
  cyanBorder:"rgba(0,212,212,0.25)",
  text:      "#E8EDF2",
  muted:     "#5A6472",
  red:       "#FF4D6A",
  redDim:    "rgba(255,77,106,0.15)",
  green:     "#00D4A0",
  greenDim:  "rgba(0,212,160,0.15)",
  amber:     "#F5A623",
};

const FONT      = Platform.OS === "ios" ? "Avenir" : undefined;
const FONT_BOLD = Platform.OS === "ios" ? "Avenir-Heavy" : undefined;
const approvalJournal = new ApprovalAttemptJournal(AsyncStorage);

// Fixed examples below are labelled explicitly; approvals never use demo data.
function buildPriorities(t: any) {
  return [
    { id: "p1", label: t.dashboard.prio1, agent: "Warren", urgent: true },
    { id: "p2", label: t.dashboard.prio2, agent: "Justitia", urgent: false },
    { id: "p3", label: t.dashboard.prio3, agent: "Nathalie", urgent: false },
  ];
}

function buildQuickCommands(t: any) {
  return [
    { id: "q1", icon: "📋", label: t.dashboard.qcDailyBrief },
    { id: "q2", icon: "📅", label: t.dashboard.qcPlanMeeting },
    { id: "q3", icon: "📊", label: t.dashboard.qcSendReport },
    { id: "q4", icon: "✉️", label: t.dashboard.qcDelegateEmail },
    { id: "q5", icon: "🔍", label: t.dashboard.qcSearchInfo },
    { id: "q6", icon: "⚡", label: t.dashboard.qcQuickAction },
  ];
}

function buildAgentPulse(t: any) {
  return [
    { id: "ag1", name: "Higgins", status: "active", task: t.dashboard.taskPrepBriefing },
    { id: "ag2", name: "Nathalie",   status: "active", task: t.dashboard.taskProcessEmails },
    { id: "ag3", name: "Warren",  status: "idle",   task: t.dashboard.taskAwaitingOrder },
    { id: "ag4", name: "Justitia",status: "idle",   task: t.dashboard.taskAwaitingOrder },
  ];
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function DashboardScreen() {
  const router = useRouter();
  const { t, language } = useLanguage();
  const ownerEpoch = useOwnerSessionEpoch();
  const reducedMotion = useSystemReducedMotion();
  const { width, fontScale } = useWindowDimensions();
  const { compact } = mobileLayout(width, fontScale);
  const PRIORITIES = buildPriorities(t);
  const QUICK_COMMANDS = buildQuickCommands(t);
  const AGENT_PULSE = buildAgentPulse(t);
  const [userName, setUserName] = useState<string | null>(null);
  const copy = commandHomeCopy(language);
  const utils = trpc.useUtils();
  const [approvalFeedback, setApprovalFeedback] = useState<Record<string, ApprovalOutcome>>({});
  const [retainedApprovals, setRetainedApprovals] = useState<Record<string, Approval>>({});
  const [confirmedIds, setConfirmedIds] = useState<Set<string>>(() => new Set());
  const [pendingApproval, setPendingApproval] = useState<string | null>(null);
  const approvalInFlight = useRef(false);
  const attemptedIds = useRef(new Set<string>());
  const mounted = useRef(false);
  const contextVersion = useRef(0);
  const [weatherLocation, setWeatherLocation] = useState<{ lat: number; lon: number; name: string } | undefined>(undefined);
  const [mcCloudStatus, setMcCloudStatus] = useState<CloudReachability>("unknown");

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; contextVersion.current += 1; };
  }, []);
  useEffect(() => {
    contextVersion.current += 1;
    setApprovalFeedback({}); setRetainedApprovals({}); setConfirmedIds(new Set()); setPendingApproval(null);
    approvalInFlight.current = false;
    attemptedIds.current.clear();
    const version = contextVersion.current;
    const current = () => mounted.current && version === contextVersion.current && getOwnerSessionEpoch() === ownerEpoch;
    void (async () => {
      try {
        const session = await commandSession();
        if (!current()) return;
        const attempts = await approvalJournal.read(session.owner);
        if (!current()) return;
        for (const attempt of attempts) attemptedIds.current.add(attempt.id);
        setConfirmedIds(new Set(attempts.filter(attempt => attempt.state === "confirmed").map(attempt => attempt.id)));
        setApprovalFeedback(Object.fromEntries(attempts.filter(attempt => attempt.state !== "confirmed").map(attempt => [attempt.id, { state: attempt.state === "sending" ? "unknown" : attempt.state }])));
      } catch { /* No local owner fallback; the private query shows sign-in errors. */ }
    })();
  }, [userName, ownerEpoch]);

  // Subtiele puls animatie op de status dot
  const pulseAnim = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reducedMotion) return;
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, { toValue: 1.6, duration: 1200, useNativeDriver: true }),
        Animated.timing(pulseAnim, { toValue: 1, duration: 1200, useNativeDriver: true }),
      ])
    );
    animation.start();
    return () => animation.stop();
  }, [pulseAnim, reducedMotion]);

  // Live Morning Briefing via server
  const briefQuery = trpc.higgins.morningBrief.useQuery(
    { userName: userName ?? undefined, language },
    { enabled: true, staleTime: 5 * 60 * 1000 }
  );

  // Daily Briefing: weer, nieuws, spreuk
  const dailyQuery = trpc.higgins.dailyBriefing.useQuery(
    // The current MC route accepts an optional string, not the legacy coords
    // object. It currently supplies a quote only; do not imply local weather.
    { lang: language, location: weatherLocation?.name },
    { staleTime: 30 * 60 * 1000, enabled: true }
  );

  // Live approvals from server
  const approvalsQuery = trpc.higgins.getPendingApprovals.useQuery(
    { userName: userName ?? undefined },
    { staleTime: 30 * 1000, refetchInterval: 30 * 1000 }
  );

  const parsedApprovals = useMemo(() => parseCommandApprovals(approvalsQuery.data), [approvalsQuery.data]);
  const approvalsReady = approvalsQuery.isSuccess && !approvalsQuery.isError && parsedApprovals !== null;
  // Retain attempted cards on any uncertain/error outcome, even during a failed poll.
  // Confirmed IDs remain suppressed if a stale list briefly returns them again.
  const approvals = reconcileCommandApprovals(parsedApprovals, retainedApprovals, confirmedIds);
  const brief = parseCommandMorningBrief(briefQuery.data);
  const daily = parseCommandDailyBrief(dailyQuery.data);
  const queryMessage = (query: { isLoading: boolean; isError: boolean; error: unknown }, valid: boolean) =>
    query.isError ? (isCommandAuthError(query.error) ? copy.auth : copy.unavailable)
      : query.isLoading ? copy.loading : !valid ? copy.contract : copy.empty;
  const approvalMessage = queryMessage(approvalsQuery, parsedApprovals !== null);
  const dailyMessage = queryMessage(dailyQuery, daily !== null);
  const weatherMessage = !dailyQuery.isError && daily && !daily.weather
    ? dailyQuery.data?.weatherSource?.status === "unavailable" ? copy.weatherUnavailable : copy.noSource
    : dailyMessage;
  const worldNewsMessage = !dailyQuery.isError && daily && dailyQuery.data?.worldNews === null ? copy.noSource : dailyMessage;
  const techNewsMessage = !dailyQuery.isError && daily && dailyQuery.data?.techNews === null ? copy.noSource : dailyMessage;
  const openChat = (prefill?: string) => {
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    router.push(prefill ? commandChatPrefill(prefill) : "/chat");
  };

  // Render an ISO timestamp as a localized relative time ("zojuist", "14 min geleden", "2 u geleden").
  // Existing relative-time strings from MC are passed through unchanged.
  const formatApprovalTime = useCallback((raw: string): string => {
    const ts = Date.parse(raw);
    if (Number.isNaN(ts)) return raw;
    const diffMin = Math.max(0, Math.round((Date.now() - ts) / 60000));
    if (diffMin < 1) return t.dashboard.timeJustNow;
    if (diffMin < 60) return `${diffMin} ${t.dashboard.timeMinAgo}`;
    const diffH = Math.round(diffMin / 60);
    if (diffH < 24) return `${diffH} ${t.dashboard.timeHourAgo}`;
    const diffD = Math.round(diffH / 24);
    return `${diffD} ${t.dashboard.timeDayAgo}`;
  }, [t]);

  // Uitklapbare secties
  const [expandedSection, setExpandedSection] = useState<string | null>(null);
  const toggleSection = (id: string) => {
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setExpandedSection((prev) => (prev === id ? null : id));
  };

  // Approval mutation
  const approvalMutation = trpc.higgins.processApproval.useMutation({ retry: false });

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(USER_NAME_KEY).then((name) => {
      if (active && name) setUserName(name);
    }).catch(() => {});
    AsyncStorage.getItem("@higgins_weather_coords").then((val) => {
      if (active && val) {
        try {
          const location = JSON.parse(val);
          if (location && Number.isFinite(location.lat) && Math.abs(location.lat) <= 90
            && Number.isFinite(location.lon) && Math.abs(location.lon) <= 180
            && typeof location.name === "string" && location.name.length <= 500) setWeatherLocation(location);
        } catch (_) {}
      }
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  // MC-cloud proxy health polling (every 30s)
  useEffect(() => {
    let mounted = true;
    let inFlight = false;
    let controller: AbortController | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const checkHealth = async () => {
      if (!mounted || inFlight) return;
      inFlight = true;
      try {
        const { getApiBaseUrl } = await import("@/constants/oauth");
        if (!mounted) return;
        controller = new AbortController();
        timeout = setTimeout(() => controller?.abort(), 10_000);
        const resp = await fetch(`${getApiBaseUrl()}/api/proxy-health`, { signal: controller.signal });
        const status = await readCommandCloudHealth(resp);
        if (!mounted) return;
        setMcCloudStatus(status);
      } catch {
        if (mounted) setMcCloudStatus("offline");
      } finally {
        if (timeout) clearTimeout(timeout);
        inFlight = false;
      }
    };
    checkHealth();
    const interval = setInterval(checkHealth, 30_000);
    return () => {
      mounted = false;
      controller?.abort();
      if (timeout) clearTimeout(timeout);
      clearInterval(interval);
    };
  }, []);

  const handleApproval = useCallback(async (item: Approval, action: "approve" | "reject") => {
    if (!approvalsReady || approvalInFlight.current || attemptedIds.current.has(item.id) || approvalFeedback[item.id]
      || confirmedIds.has(item.id) || !parsedApprovals?.some(current => current.id === item.id) || getOwnerSessionEpoch() !== ownerEpoch) return;
    const version = contextVersion.current;
    const current = () => mounted.current && version === contextVersion.current && getOwnerSessionEpoch() === ownerEpoch;
    approvalInFlight.current = true;
    attemptedIds.current.add(item.id);
    setPendingApproval(item.id);
    setRetainedApprovals(prev => ({ ...prev, [item.id]: item }));
    let outcome: ApprovalOutcome = { state: "unknown" };
    try {
      const session = await commandSession();
      if (!current()) return;
      const attempt = await approvalJournal.claim(session.owner, item, action, current);
      if (!current() || !attempt) return;
      if (attempt.state !== "sending") {
        outcome = { state: attempt.state };
      } else {
        // The durable claim must succeed before the one ordinary mutation. Recheck
        // server-derived owner after storage; a stale card never travels as B.
        const liveSession = await commandSession();
        if (!current() || liveSession.owner !== session.owner) return;
        outcome = await performCommandApproval(item, action, () => {
          if (!current()) throw new Error("MC_DEVICE_SESSION_REQUIRED");
          return approvalMutation.mutateAsync({
        approvalId: item.id,
        action,
        agentName: item.agent,
        actionDescription: item.action,
        userName: userName ?? undefined,
          });
        });
        if (!current()) return;
        // Failure here retains the durable sending/unknown tombstone. It never
        // converts an acknowledged MC action into a new mutation opportunity.
        await approvalJournal.finish(session.owner, item.id, outcome, current).catch(() => {});
      }
    } catch (error) {
      outcome = { state: isCommandAuthError(error) ? "auth" : "unknown" };
    }
    if (!current()) return;
    approvalInFlight.current = false;
    setPendingApproval(null);
    setApprovalFeedback(prev => ({ ...prev, [item.id]: outcome }));
    if (outcome.state === "confirmed") {
      setConfirmedIds(prev => new Set([...prev, item.id]));
      setRetainedApprovals(prev => { const next = { ...prev }; delete next[item.id]; return next; });
      if (Platform.OS !== "web") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      // Invalidation of this existing input/key refetches the active list. A failed
      // refresh must never turn an acknowledged decision into a second mutation.
      void utils.higgins.getPendingApprovals.invalidate({ userName: userName ?? undefined }).catch(() => {});
    }
  }, [userName, ownerEpoch, approvalMutation, approvalsReady, approvalFeedback, parsedApprovals, confirmedIds, utils]);

  return (
    <ScreenContainer containerClassName="bg-background">
      <AppBackground>
      <ScrollView
        style={{ flex: 1, backgroundColor: "transparent" }}
        contentContainerStyle={{ paddingBottom: 32 }}
        showsVerticalScrollIndicator={false}
      >
        {/* ── Header met logo + taalwisselaar ── */}
        <View style={[s.header, compact && s.headerCompact]}>
          <View style={s.headerLeft}>
            <HigginsAvatar size={36} />
            <View style={{ marginLeft: 10 }}>
              <Text style={s.title}>{t.dashboard.title}</Text>
            </View>
            {/* Weerbadge naast logo */}
            {!compact && daily?.weather && (
              <View style={s.weatherBadge}>
                <Text style={s.weatherBadgeIcon}>{commandWeatherIcon(daily.weather.icon)}</Text>
                <Text style={s.weatherBadgeText}>
                  {daily.weather.temperature}°  {daily.weather.location}
                </Text>
              </View>
            )}
          </View>
          <View style={s.headerRight}>
            <LanguageSwitcher />
            <View accessibilityLabel={copy.cloudNote} style={[s.statusBadge, mcCloudStatus === "unknown" && { backgroundColor: C.surface2, borderColor: C.muted }, mcCloudStatus === "offline" && { backgroundColor: C.redDim, borderColor: "rgba(255,77,106,0.3)" }, mcCloudStatus === "degraded" && { backgroundColor: "rgba(245,158,11,0.15)", borderColor: "rgba(245,158,11,0.3)" }]}>
              <Animated.View style={[s.statusDot, { transform: [{ scale: pulseAnim }] }, mcCloudStatus === "unknown" && { backgroundColor: C.muted }, mcCloudStatus === "offline" && { backgroundColor: C.red }, mcCloudStatus === "degraded" && { backgroundColor: "#F59E0B" }]} />
              <Text style={[s.statusText, mcCloudStatus === "unknown" && { color: C.muted }, mcCloudStatus === "offline" && { color: C.red }, mcCloudStatus === "degraded" && { color: "#F59E0B" }]}>{copy.cloud}: {mcCloudStatus === "online" ? t.common.online : mcCloudStatus === "degraded" ? copy.degraded : mcCloudStatus === "unknown" ? copy.unknownCloud : t.common.offline}</Text>
            </View>
          </View>
        </View>

        {/* ── Morning Brief ── */}
        <View style={s.briefCard}>
          <View style={s.briefHeader}>
            <HigginsAvatar size={38} />
            <View style={{ flex: 1 }}>
              <Text style={s.briefLabel}>{t.dashboard.morningBriefing}</Text>
              <Text style={s.briefDate}>{brief?.date ?? ""}</Text>
            </View>
          </View>
          <Text style={s.briefSummary}>
            {briefQuery.isLoading || briefQuery.isError || !brief || !brief.brief.trim()
              ? queryMessage(briefQuery, brief !== null) : brief.brief}
          </Text>
          {((briefQuery.isError && isCommandAuthError(briefQuery.error))
            || (approvalsQuery.isError && isCommandAuthError(approvalsQuery.error))) && (
            <Pressable accessibilityRole="button" accessibilityLabel={copy.connect}
              style={({ pressed }) => [s.briefCta, { minHeight: 44 }, pressed && { opacity: 0.75 }]}
              onPress={() => router.push("/settings")}>
              <Text style={s.briefCtaText}>{copy.connect}</Text>
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t.dashboard.discussWithHiggins}
            accessibilityState={{ disabled: !brief?.brief.trim() || briefQuery.isError }}
            disabled={!brief?.brief.trim() || briefQuery.isError}
            style={({ pressed }) => [s.briefCta, pressed && { opacity: 0.75, transform: [{ scale: 0.97 }] }]}
            onPress={() => brief?.brief.trim() && openChat(`${copy.discuss}\n\n${brief.brief}`)}
          >
            <Text style={s.briefCtaText}>{t.dashboard.discussWithHiggins}</Text>
          </Pressable>
        </View>

        {/* ── Weer ── */}
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: expandedSection === "weather" }} onPress={() => toggleSection("weather")} style={s.infoCard}>
          <View style={s.infoCardHeader}>
            <Text style={s.infoCardIcon}>
              {daily?.weather ? commandWeatherIcon(daily.weather.icon) : "🌡️"}
            </Text>
            <View style={{ flex: 1 }}>
              <Text style={s.infoCardTitle}>
                {language === "de" ? "Wetter heute" : language === "en" ? "Today's Weather" : "Weer vandaag"}
              </Text>
              {daily?.weather && !dailyQuery.isError ? (
                <Text style={s.infoCardSubtitle}>
                  {daily.weather.temperature}°C · {daily.weather.description} · {daily.weather.location}
                </Text>
              ) : <Text style={s.infoCardSubtitle}>{weatherMessage}</Text>}
            </View>
            <Text style={[s.chevron, expandedSection === "weather" && s.chevronOpen]}>›</Text>
          </View>
          {expandedSection === "weather" && daily?.weather && !dailyQuery.isError && (
            <View style={s.infoCardBody}>
              <View style={s.weatherGrid}>
                <View style={[s.weatherItem, compact && s.twoColumnItem]}>
                  <Text style={s.weatherValue}>{daily.weather.tempMax}°/{daily.weather.tempMin}°</Text>
                  <Text style={s.weatherLabel}>{language === "de" ? "Max/Min" : "Max/Min"}</Text>
                </View>
                <View style={[s.weatherItem, compact && s.twoColumnItem]}>
                  <Text style={s.weatherValue}>{daily.weather.feelsLike}°C</Text>
                  <Text style={s.weatherLabel}>{language === "de" ? "Gefühlt" : language === "en" ? "Feels like" : "Gevoeld"}</Text>
                </View>
                <View style={[s.weatherItem, compact && s.twoColumnItem]}>
                  <Text style={s.weatherValue}>{daily.weather.windSpeed} km/h</Text>
                  <Text style={s.weatherLabel}>{language === "de" ? "Wind" : "Wind"}</Text>
                </View>
                <View style={[s.weatherItem, compact && s.twoColumnItem]}>
                  <Text style={s.weatherValue}>{daily.weather.humidity}%</Text>
                  <Text style={s.weatherLabel}>{language === "de" ? "Luftfeuchtigkeit" : language === "en" ? "Humidity" : "Vochtigheid"}</Text>
                </View>
                <View style={[s.weatherItem, compact && s.twoColumnItem]}>
                  <Text style={s.weatherValue}>UV {daily.weather.uvIndex}</Text>
                  <Text style={s.weatherLabel}>{language === "de" ? "UV-Tagesmaximum" : language === "en" ? "Daily max UV" : "UV-dagmaximum"}</Text>
                </View>
                <View style={[s.weatherItem, compact && s.twoColumnItem]}>
                  <Text style={s.weatherValue}>{daily.weather.precipitation} mm</Text>
                  <Text style={s.weatherLabel}>{language === "de" ? "Niederschlag im aktuellen Intervall" : language === "en" ? "Precipitation in current interval" : "Neerslag huidig interval"}</Text>
                </View>
              </View>
              {dailyQuery.data?.weatherSource?.provider === "open-meteo" && (
                <Text accessibilityRole="link" style={[s.weatherLabel, { marginTop: 12, minHeight: 44, paddingVertical: 12 }]}
                  onPress={(event) => { event.stopPropagation(); void Linking.openURL("https://open-meteo.com/").catch(() => {}); }}>
                  {language === "de" ? "Quelle" : language === "en" ? "Source" : "Bron"}: Open-Meteo · Bottighofen
                </Text>
              )}
            </View>
          )}
        </Pressable>

        {/* ── Wereldnieuws ── */}
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: expandedSection === "news" }} onPress={() => toggleSection("news")} style={s.infoCard}>
          <View style={s.infoCardHeader}>
            <Text style={s.infoCardIcon}>🌍</Text>
            <View style={{ flex: 1 }}>
              <Text style={s.infoCardTitle}>
                {language === "de" ? "Weltnachrichten" : language === "en" ? "World News" : "Wereldnieuws"}
              </Text>
              <Text style={s.infoCardSubtitle}>
                {worldNewsMessage === copy.noSource ? copy.noSource
                  : language === "de" ? "Top 3 heute" : language === "en" ? "Top 3 today" : "Top 3 vandaag"}
              </Text>
            </View>
            <Text style={[s.chevron, expandedSection === "news" && s.chevronOpen]}>›</Text>
          </View>
          {expandedSection === "news" && (
            <View style={s.infoCardBody}>
              {!dailyQuery.isError && (daily?.worldNews ?? []).map((headline: string, i: number) => (
                <View key={i} style={s.newsItem}>
                  <View style={s.newsDot} />
                  <Text style={s.newsText}>{headline}</Text>
                </View>
              ))}
              {(dailyQuery.isLoading || dailyQuery.isError || !daily?.worldNews.length) && <Text style={s.loadingText}>{worldNewsMessage}</Text>}
            </View>
          )}
        </Pressable>

        {/* ── AI & Blockchain ── */}
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: expandedSection === "tech" }} onPress={() => toggleSection("tech")} style={s.infoCard}>
          <View style={s.infoCardHeader}>
            <Text style={s.infoCardIcon}>🤖</Text>
            <View style={{ flex: 1 }}>
              <Text style={s.infoCardTitle}>
                {language === "de" ? "KI & Blockchain" : language === "en" ? "AI & Blockchain" : "AI & Blockchain"}
              </Text>
              <Text style={s.infoCardSubtitle}>
                {techNewsMessage === copy.noSource ? copy.noSource
                  : language === "de" ? "Neueste Innovationen" : language === "en" ? "Latest innovations" : "Laatste innovaties"}
              </Text>
            </View>
            <Text style={[s.chevron, expandedSection === "tech" && s.chevronOpen]}>›</Text>
          </View>
          {expandedSection === "tech" && (
            <View style={s.infoCardBody}>
              {!dailyQuery.isError && (daily?.techNews ?? []).map((headline: string, i: number) => (
                <View key={i} style={s.newsItem}>
                  <View style={[s.newsDot, { backgroundColor: C.cyan }]} />
                  <Text style={s.newsText}>{headline}</Text>
                </View>
              ))}
              {(dailyQuery.isLoading || dailyQuery.isError || !daily?.techNews.length) && <Text style={s.loadingText}>{techNewsMessage}</Text>}
            </View>
          )}
        </Pressable>

        {/* A failed read must not silently remove the quote section. */}
        <View style={s.quoteCard}>
          <Text style={s.quoteIcon}>💡</Text>
          <Text style={s.quoteAuthor}>{copy.quoteTitle}</Text>
          <Text accessibilityLiveRegion="polite" style={s.quoteText}>
            {!dailyQuery.isError && daily?.quote?.text ? `"${daily.quote.text}"`
              : dailyQuery.isLoading ? t.dashboard.quoteLoading : dailyMessage}
          </Text>
          {!dailyQuery.isError && daily?.quote?.author ? (
            <Text style={s.quoteAuthor}>— {daily.quote.author}</Text>
          ) : null}
        </View>

        {/* ── Goedkeuringen ── */}
        {(approvals.length === 0 || !approvalsReady) && (
          <View style={s.section}>
            <Text style={s.sectionTitle}>{t.dashboard.awaitingApproval}</Text>
            <View style={s.approvalEmpty}>
              <Text accessibilityLiveRegion="polite" style={s.approvalEmptyText}>{approvalsReady ? t.dashboard.noApprovals : approvalMessage}</Text>
            </View>
          </View>
        )}
        {approvals.length > 0 && (
          <View style={s.section}>
            <View style={s.sectionHeaderRow}>
              <Text style={s.sectionTitle}>{t.dashboard.awaitingApproval}</Text>
              <View style={s.countBadge}>
                <Text style={s.countBadgeText}>{approvals.length}</Text>
              </View>
            </View>
            {approvals.map((item) => (
              <View key={item.id} style={s.approvalCard}>
                <View style={s.approvalTop}>
                  <Text style={s.approvalAgent}>{item.agent}</Text>
                  <Text style={s.approvalTime}>{formatApprovalTime(item.time)}</Text>
                </View>
                <Text style={s.approvalAction}>{item.action}</Text>
                {approvalFeedback[item.id] ? (
                  <View style={[s.briefHighlight, { marginTop: 8 }]}>
                    <Text accessibilityLiveRegion="polite" style={[s.briefHighlightText, { fontSize: 13 }]}>
                      {copy[approvalFeedback[item.id].state]}
                    </Text>
                  </View>
                ) : (
                  <View style={s.approvalButtons}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${t.dashboard.approve}: ${item.agent} — ${item.action}`}
                      accessibilityState={{ disabled: !approvalsReady || approvalMutation.isPending || pendingApproval !== null, busy: pendingApproval === item.id }}
                      style={({ pressed }) => [s.btnApprove, pressed && { opacity: 0.75 }, approvalMutation.isPending && { opacity: 0.5 }]}
                      onPress={() => handleApproval(item, "approve")}
                      disabled={!approvalsReady || approvalMutation.isPending || pendingApproval !== null}
                    >
                      <Text style={s.btnApproveText}>✓  {t.dashboard.approve}</Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${t.dashboard.reject}: ${item.agent} — ${item.action}`}
                      accessibilityState={{ disabled: !approvalsReady || approvalMutation.isPending || pendingApproval !== null, busy: pendingApproval === item.id }}
                      style={({ pressed }) => [s.btnReject, pressed && { opacity: 0.75 }, approvalMutation.isPending && { opacity: 0.5 }]}
                      onPress={() => handleApproval(item, "reject")}
                      disabled={!approvalsReady || approvalMutation.isPending || pendingApproval !== null}
                    >
                      <Text style={s.btnRejectText}>✕  {t.dashboard.reject}</Text>
                    </Pressable>
                  </View>
                )}
                {pendingApproval === item.id && <Text accessibilityLiveRegion="polite" style={s.loadingText}>{copy.processing}</Text>}
              </View>
            ))}
          </View>
        )}

        {/* ── Prioriteiten ── */}
        <View style={s.section}>
          <Text style={s.sectionTitle}>{t.dashboard.prioritiesToday}</Text>
          <Text style={[s.loadingText, { marginBottom: 10 }]}>{copy.examples}</Text>
          {PRIORITIES.map((item, index) => (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={`${copy.examples}: ${item.label}`}
              style={({ pressed }) => [s.priorityItem, pressed && { opacity: 0.75, transform: [{ scale: 0.99 }] }]}
              onPress={() => openChat(`${copy.examples}\n${item.label} (${item.agent})`)}
            >
              <View style={[s.priorityNum, item.urgent && s.priorityNumUrgent]}>
                <Text style={[s.priorityNumText, item.urgent && { color: C.cyan }]}>{index + 1}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={s.priorityLabel}>{item.label}</Text>
                <Text style={s.priorityAgent}>{t.dashboard.via} {item.agent}</Text>
              </View>
              {item.urgent && (
                <View style={s.urgentTag}>
                  <Text style={s.urgentTagText}>{t.dashboard.urgent}</Text>
                </View>
              )}
              <Text style={s.arrow}>›</Text>
            </Pressable>
          ))}
        </View>

        {/* ── Snelle Opdrachten ── */}
        <View style={s.section}>
          <Text style={s.sectionTitle}>{t.dashboard.quickCommands}</Text>
          <View style={s.commandGrid}>
            {QUICK_COMMANDS.map((cmd) => (
              <Pressable
                key={cmd.id}
                accessibilityRole="button"
                accessibilityLabel={cmd.label}
                style={({ pressed }) => [
                  s.commandCard,
                  compact && s.twoColumnItem,
                  pressed && { opacity: 0.7, transform: [{ scale: 0.95 }] },
                ]}
                onPress={() => openChat(cmd.label)}
              >
                <Text style={s.commandIcon}>{cmd.icon}</Text>
                <Text style={s.commandLabel}>{cmd.label}</Text>
              </Pressable>
            ))}
          </View>
        </View>

        {/* ── Team Pulse ── */}
        <View style={s.section}>
          <Text style={s.sectionTitle}>{t.tabs.teamPulse}</Text>
          <Text style={[s.loadingText, { marginBottom: 10 }]}>{copy.examples}</Text>
          {AGENT_PULSE.map((agent) => (
            <View key={agent.id} style={s.pulseItem}>
              <View style={[s.pulseDot, { backgroundColor: agent.status === "active" ? C.green : C.muted }]} />
              <Text style={s.pulseName}>{agent.name}</Text>
              <Text style={s.pulseTask} numberOfLines={1}>{agent.task}</Text>
              <View style={[s.pulseTag, { backgroundColor: agent.status === "active" ? C.greenDim : "rgba(90,100,114,0.2)" }]}>
                <Text style={[s.pulseTagText, { color: agent.status === "active" ? C.green : C.muted }]}>
                  {agent.status === "active" ? t.dashboard.active : t.dashboard.standby}
                </Text>
              </View>
            </View>
          ))}
        </View>

        {/* ── CTA ── */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t.dashboard.speakWithHiggins}
          style={({ pressed }) => [s.chatCta, pressed && { opacity: 0.85, transform: [{ scale: 0.98 }] }]}
          onPress={() => openChat()}
        >
          <HigginsAvatar size={42} />
          <View style={{ flex: 1 }}>
            <Text style={s.chatCtaTitle}>{t.dashboard.speakWithHiggins}</Text>
            <Text style={s.chatCtaSub}>{t.dashboard.speakWithHigginsSub}</Text>
          </View>
          <Text style={s.chatCtaArrow}>›</Text>
        </Pressable>
      </ScrollView>
      </AppBackground>
    </ScreenContainer>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────
const s = StyleSheet.create({
  // Header
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 20,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    flex: 1,
  },
  headerCompact: { flexDirection: "column", alignItems: "stretch", gap: 10, paddingVertical: 14 },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  title: {
    fontSize: 18,
    fontWeight: "800",
    color: C.text,
    fontFamily: FONT_BOLD,
    letterSpacing: -0.2,
  },
  statusBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: C.greenDim,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: "rgba(0,212,160,0.3)",
    gap: 5,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: C.green,
  },
  statusText: {
    fontSize: 10,
    color: C.green,
    fontWeight: "700",
    fontFamily: FONT,
    letterSpacing: 0.5,
  },

  // Weerbadge in header
  weatherBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(255,255,255,0.07)",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.12)",
    gap: 4,
    marginLeft: 8,
  },
  weatherBadgeIcon: {
    fontSize: 13,
  },
  weatherBadgeText: {
    fontSize: 11,
    color: C.muted,
    fontFamily: FONT,
    fontWeight: "600",
  },

  // Brief card — glassmorphism
  briefCard: {
    marginHorizontal: 20,
    marginBottom: 24,
    backgroundColor: "rgba(0,212,212,0.06)",
    borderRadius: 20,
    padding: 18,
    borderWidth: 1,
    borderColor: "rgba(0,212,212,0.35)",
    gap: 12,
    shadowColor: C.cyan,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 20,
  },
  briefHeader: { flexDirection: "row", alignItems: "center", gap: 12 },
  briefLabel: {
    fontSize: 10,
    fontWeight: "800",
    color: C.cyan,
    fontFamily: FONT_BOLD,
    letterSpacing: 2,
  },
  briefDate: { fontSize: 11, color: C.muted, marginTop: 2, fontFamily: FONT },
  newBadge: {
    backgroundColor: C.cyanDim,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: C.cyanBorder,
  },
  newBadgeText: {
    fontSize: 9,
    color: C.cyan,
    fontWeight: "800",
    fontFamily: FONT_BOLD,
    letterSpacing: 1.5,
  },
  briefSummary: {
    fontSize: 13,
    color: C.text,
    lineHeight: 21,
    fontFamily: FONT,
    opacity: 0.85,
  },
  briefHighlight: {
    backgroundColor: C.cyanDim,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderLeftWidth: 3,
    borderLeftColor: C.cyan,
  },
  briefHighlightText: {
    fontSize: 12,
    color: C.cyan,
    fontWeight: "700",
    fontFamily: FONT_BOLD,
  },
  briefCta: {
    alignSelf: "flex-start",
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 16,
    paddingVertical: 9,
    backgroundColor: C.cyan,
    borderRadius: 12,
  },
  briefCtaText: {
    fontSize: 13,
    color: "#0A0C0E",
    fontWeight: "800",
    fontFamily: FONT_BOLD,
  },

  // Sections
  section: { paddingHorizontal: 20, marginBottom: 24 },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 12,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: "800",
    color: C.text,
    fontFamily: FONT_BOLD,
    letterSpacing: -0.2,
    marginBottom: 12,
  },
  countBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: C.red,
    alignItems: "center",
    justifyContent: "center",
  },
  countBadgeText: {
    fontSize: 11,
    color: "#fff",
    fontWeight: "800",
    fontFamily: FONT_BOLD,
  },

  // Approvals — glassmorphism
  approvalEmpty: {
    paddingVertical: 18,
    paddingHorizontal: 16,
    borderRadius: 14,
    backgroundColor: "rgba(52,211,153,0.06)",
    borderWidth: 1,
    borderColor: "rgba(52,211,153,0.18)",
    alignItems: "center",
  },
  approvalEmptyText: {
    color: "#8FB7AC",
    fontSize: 13,
    fontWeight: "500",
  },
  approvalCard: {
    backgroundColor: "rgba(255,77,106,0.06)",
    borderRadius: 16,
    padding: 14,
    borderWidth: 1,
    borderColor: "rgba(255,77,106,0.35)",
    gap: 8,
    marginBottom: 10,
    shadowColor: "#FF4D6A",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.18,
    shadowRadius: 12,
  },
  approvalTop: { flexDirection: "row", justifyContent: "space-between" },
  approvalAgent: {
    fontSize: 12,
    fontWeight: "800",
    color: C.cyan,
    fontFamily: FONT_BOLD,
    letterSpacing: 0.5,
  },
  approvalTime: { fontSize: 11, color: C.muted, fontFamily: FONT },
  approvalAction: {
    fontSize: 13,
    color: C.text,
    lineHeight: 19,
    fontFamily: FONT,
  },
  approvalButtons: { flexDirection: "row", gap: 8, marginTop: 4 },
  btnApprove: {
    flex: 1,
    minHeight: 44,
    justifyContent: "center",
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: "center",
    backgroundColor: C.greenDim,
    borderWidth: 1,
    borderColor: "rgba(0,212,160,0.3)",
  },
  btnApproveText: {
    fontSize: 13,
    fontWeight: "700",
    color: C.green,
    fontFamily: FONT_BOLD,
  },
  btnReject: {
    flex: 1,
    minHeight: 44,
    justifyContent: "center",
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: "center",
    backgroundColor: C.redDim,
    borderWidth: 1,
    borderColor: "rgba(255,77,106,0.3)",
  },
  btnRejectText: {
    fontSize: 13,
    fontWeight: "700",
    color: C.red,
    fontFamily: FONT_BOLD,
  },

  // Priorities — glassmorphism
  priorityItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: "rgba(255,255,255,0.04)",
    borderRadius: 14,
    padding: 14,
    borderWidth: 1,
    borderColor: "rgba(0,212,212,0.18)",
    marginBottom: 8,
    shadowColor: C.cyan,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
  },
  priorityNum: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: C.surface2,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: C.border,
  },
  priorityNumUrgent: {
    borderColor: C.cyanBorder,
    backgroundColor: C.cyanDim,
  },
  priorityNumText: {
    fontSize: 13,
    fontWeight: "800",
    color: C.muted,
    fontFamily: FONT_BOLD,
  },
  priorityLabel: {
    fontSize: 13,
    fontWeight: "600",
    color: C.text,
    lineHeight: 18,
    fontFamily: FONT,
  },
  priorityAgent: { fontSize: 11, color: C.muted, marginTop: 2, fontFamily: FONT },
  urgentTag: {
    backgroundColor: C.redDim,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: "rgba(255,77,106,0.3)",
  },
  urgentTagText: {
    fontSize: 9,
    color: C.red,
    fontWeight: "800",
    fontFamily: FONT_BOLD,
    letterSpacing: 1,
  },
  arrow: { fontSize: 22, color: C.muted, fontWeight: "300" },

  // Quick commands
  commandGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  commandCard: {
    width: "30%",
    aspectRatio: 1,
    backgroundColor: "rgba(0,212,212,0.05)",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(0,212,212,0.22)",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    shadowColor: C.cyan,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 10,
  },
  commandIcon: { fontSize: 22 },
  twoColumnItem: { width: "48%" },
  commandLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: C.text,
    textAlign: "center",
    paddingHorizontal: 6,
    fontFamily: FONT_BOLD,
    letterSpacing: 0.2,
  },

  // Team Pulse
  pulseItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "rgba(255,255,255,0.04)",
    borderRadius: 12,
    padding: 12,
    borderWidth: 1,
    borderColor: "rgba(0,212,212,0.15)",
    marginBottom: 8,
  },
  pulseDot: { width: 8, height: 8, borderRadius: 4 },
  pulseName: {
    fontSize: 13,
    fontWeight: "700",
    color: C.text,
    width: 72,
    fontFamily: FONT_BOLD,
  },
  pulseTask: { flex: 1, fontSize: 12, color: C.muted, fontFamily: FONT },
  pulseTag: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
  pulseTagText: { fontSize: 10, fontWeight: "700", fontFamily: FONT_BOLD },

  // Chat CTA
  chatCta: {
    marginHorizontal: 20,
    backgroundColor: C.cyan,
    borderRadius: 18,
    padding: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    shadowColor: C.cyan,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 20,
  },
  chatCtaTitle: {
    fontSize: 15,
    fontWeight: "800",
    color: "#0A0C0E",
    fontFamily: FONT_BOLD,
  },
  chatCtaSub: {
    fontSize: 12,
    color: "rgba(10,12,14,0.65)",
    marginTop: 2,
    fontFamily: FONT,
  },
  chatCtaArrow: {
    fontSize: 26,
    color: "rgba(10,12,14,0.5)",
    fontWeight: "300",
  },

  // Info cards (weer, nieuws, spreuk)
  infoCard: {
    marginHorizontal: 20,
    marginBottom: 12,
    backgroundColor: "rgba(17,20,24,0.85)",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(0,212,212,0.18)",
    overflow: "hidden",
  },
  infoCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    padding: 14,
    gap: 12,
  },
  infoCardIcon: {
    fontSize: 24,
    width: 32,
    textAlign: "center",
  },
  infoCardTitle: {
    fontSize: 14,
    fontWeight: "700",
    color: C.text,
    fontFamily: FONT_BOLD,
  },
  infoCardSubtitle: {
    fontSize: 12,
    color: C.muted,
    marginTop: 2,
    fontFamily: FONT,
  },
  chevron: {
    fontSize: 22,
    color: C.muted,
    fontWeight: "300",
    transform: [{ rotate: "0deg" }],
  },
  chevronOpen: {
    transform: [{ rotate: "90deg" }],
    color: C.cyan,
  },
  infoCardBody: {
    paddingHorizontal: 14,
    paddingBottom: 14,
    borderTopWidth: 1,
    borderTopColor: "rgba(0,212,212,0.1)",
    paddingTop: 12,
  },

  // Weer grid
  weatherGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  weatherItem: {
    width: "30%",
    backgroundColor: "rgba(0,212,212,0.06)",
    borderRadius: 10,
    padding: 10,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "rgba(0,212,212,0.12)",
  },
  weatherValue: {
    fontSize: 15,
    fontWeight: "800",
    color: C.cyan,
    fontFamily: FONT_BOLD,
  },
  weatherLabel: {
    fontSize: 10,
    color: C.muted,
    marginTop: 3,
    fontFamily: FONT,
    textAlign: "center",
  },

  // Nieuws items
  newsItem: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    marginBottom: 10,
  },
  newsDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: C.amber,
    marginTop: 5,
    flexShrink: 0,
  },
  newsText: {
    flex: 1,
    fontSize: 13,
    color: C.text,
    lineHeight: 19,
    fontFamily: FONT,
  },
  loadingText: {
    fontSize: 20,
    color: C.muted,
    textAlign: "center",
    paddingVertical: 8,
  },

  // Spreuk card
  quoteCard: {
    marginHorizontal: 20,
    marginBottom: 24,
    backgroundColor: "rgba(245,166,35,0.06)",
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: "rgba(245,166,35,0.25)",
    alignItems: "center",
    gap: 10,
  },
  quoteIcon: {
    fontSize: 28,
  },
  quoteText: {
    fontSize: 14,
    color: C.text,
    fontStyle: "italic",
    textAlign: "center",
    lineHeight: 22,
    fontFamily: FONT,
  },
  quoteAuthor: {
    fontSize: 12,
    color: C.amber,
    fontWeight: "700",
    fontFamily: FONT_BOLD,
    letterSpacing: 0.3,
  },
});
