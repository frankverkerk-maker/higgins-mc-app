/** One canonical directory. Local edition is a display restriction, never MC
 * authorization. The public server route remains public until the real bridge
 * supplies a verified internal identity contract. */
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getApiBaseUrl } from "../constants/oauth";
import { getTeam, getDepartments, type DepartmentMeta, type Edition, type Agent } from "../constants/team";
import { canonicalizeFeedAgents, effectiveTeamEdition, mapTeamFeedAgents, teamFeedSchema, teamFeedFreshness,
  TEAM_FRESH_MS, TEAM_MAX_AGE_MS, whitelabVisible } from "./team-feed-mapper";

export const MC_TEAM_FEED_URL_KEY = "higgins_mc_team_feed_url";
const ENV_FEED_URL = (process.env.EXPO_PUBLIC_MC_TEAM_FEED_URL ?? "").trim();
const REFRESH_INTERVAL_MS = 60_000;
export type TeamFeedSource = "live" | "stale" | "builtin";
export interface TeamFeedResult {
  team: Agent[];
  departments: DepartmentMeta[];
  edition: Edition;
  source: TeamFeedSource;
  loading: boolean;
  error: string | null;
  refresh: () => void;
}
type Snapshot = Omit<TeamFeedResult, "refresh"> & { origin: number | null; context: string };

function departmentsFor(team: Agent[], edition: Edition): DepartmentMeta[] {
  const departments = [...getDepartments(edition)];
  const known = new Set(departments.map(department => department.name));
  for (const name of [...new Set(team.map(agent => agent.department))].sort()) {
    if (!known.has(name)) departments.push({
      id: `external:${name}`, name, head: "—",
      classified: team.some(agent => agent.department === name && agent.isClassified),
    });
  }
  return departments;
}

function builtin(edition: Edition, context: string, loading: boolean, error: string | null = null): Snapshot {
  return { team: getTeam(edition), departments: getDepartments(edition), edition,
    source: "builtin", loading, error, origin: null, context };
}

/** Applied during render as well as async transitions: never show the previous
 * broader context for one frame while waiting for an effect or a network call. */
export function restrictTeamSnapshot(snapshot: Snapshot, edition: Edition, context: string, now: number): Snapshot {
  if (snapshot.context !== context) return builtin(edition, context, true);
  const effective = effectiveTeamEdition(edition, snapshot.edition);
  const age = snapshot.origin === null ? null : now - snapshot.origin;
  if (age !== null && (age < 0 || age >= TEAM_MAX_AGE_MS)) {
    return builtin(effective, context, snapshot.loading, snapshot.error);
  }
  const team = effective === "whitelab" ? snapshot.team.filter(whitelabVisible) : snapshot.team;
  return { ...snapshot, team, edition: effective, departments: departmentsFor(team, effective),
    source: snapshot.source === "live" && age !== null && age >= TEAM_FRESH_MS ? "stale" : snapshot.source };
}

function sameOriginFeedUrl(): string {
  if (Platform.OS === "web" && typeof window !== "undefined") {
    const { hostname, origin, protocol } = window.location;
    if (/^8081-/.test(hostname)) return `${protocol}//${hostname.replace(/^8081-/, "3000-")}/api/app/team-feed`;
    return `${origin}/api/app/team-feed`;
  }
  const base = getApiBaseUrl();
  if (!base) throw new Error("feed_url_unavailable");
  return `${base}/api/app/team-feed`;
}

export async function resolveFeedUrl(): Promise<string> {
  let stored: string | undefined;
  try { stored = (await AsyncStorage.getItem(MC_TEAM_FEED_URL_KEY))?.trim(); }
  catch { /* Optional setting, no credentials read. */ }
  const url = stored || ENV_FEED_URL || sameOriginFeedUrl();
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error("feed_url_invalid");
  return url;
}

export function useTeamFeed(fallbackEdition: Edition = "whitelab", options: { ready?: boolean; contextKey?: string } = {}): TeamFeedResult {
  const ready = options.ready !== false;
  // Optional invalidation key is not authentication evidence. The current route
  // has no private owner data; bridge integration must supply its own real scope.
  const context = options.contextKey ?? "public-directory";
  const key = JSON.stringify([context, fallbackEdition, ready]);
  const currentKey = useRef(key);
  currentKey.current = key;
  const restriction = useRef<{ context: string; edition: Edition }>({ context, edition: "internal" });
  if (restriction.current.context !== context) restriction.current = { context, edition: "internal" };
  const allowedEdition = effectiveTeamEdition(fallbackEdition, restriction.current.edition);
  const active = useRef<{ key: string; controller: AbortController; promise: Promise<void> } | null>(null);
  const [state, setState] = useState<Snapshot>(() => builtin(ready ? allowedEdition : "whitelab", context, ready));

  const load = useCallback((): Promise<void> => {
    if (!ready || currentKey.current !== key) return Promise.resolve();
    if (active.current?.key === key) return active.current.promise;
    active.current?.controller.abort();
    const requestEdition = effectiveTeamEdition(fallbackEdition, restriction.current.edition);
    const controller = new AbortController();
    const flight = { key, controller, promise: Promise.resolve() };
    active.current = flight;
    const current = () => currentKey.current === key && active.current === flight && !controller.signal.aborted;
    setState(previous => ({ ...restrictTeamSnapshot(previous, requestEdition, context, Date.now()), loading: true, error: null }));
    flight.promise = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cancelled = new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true });
      });
      timer = setTimeout(() => controller.abort(), 35_000);
      try {
        const operation = (async () => {
          const url = await resolveFeedUrl();
          if (!current()) throw new Error("cancelled");
          const response = await fetch(url, { signal: controller.signal, redirect: "error", credentials: "omit", headers: { Accept: "application/json" } });
          if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? "auth" : "unavailable");
          if (!(response.headers.get("content-type") ?? "").includes("application/json")) throw new Error("protocol");
          const parsed = teamFeedSchema.parse(await response.json());
          const freshness = teamFeedFreshness(parsed, Date.now());
          const edition = effectiveTeamEdition(requestEdition, parsed.edition);
          // Merge classification before the final visibility filter.
          const normalized = canonicalizeFeedAgents(parsed.agents);
          const permitted = edition === "whitelab" ? normalized.filter(whitelabVisible) : normalized;
          const mapped = mapTeamFeedAgents(permitted, getTeam("internal"));
          const team = edition === "whitelab" ? mapped.filter(whitelabVisible) : mapped;
          return { team, departments: departmentsFor(team, edition), edition,
            source: freshness.source, origin: freshness.origin, context, loading: false, error: null } satisfies Snapshot;
        })();
        const next = await Promise.race([operation, cancelled]);
        if (!current()) return;
        restriction.current = { context, edition: next.edition };
        setState(next);
      } catch (error) {
        // Aborted old contexts and unmounted consumers never write back. A real
        // deadline on the current context still settles loading/error safely.
        if (currentKey.current !== key || active.current !== flight) return;
        const message = controller.signal.aborted ? "timeout" : error instanceof Error && error.message === "auth" ? "auth" : "unavailable";
        setState(previous => {
          const edition = effectiveTeamEdition(requestEdition, restriction.current.edition);
          const safe = restrictTeamSnapshot(previous, edition, context, Date.now());
          return { ...safe, source: safe.source === "builtin" ? "builtin" : "stale", loading: false, error: message };
        });
      } finally {
        clearTimeout(timer);
        if (active.current === flight) active.current = null;
      }
    })();
    return flight.promise;
  }, [key, ready, fallbackEdition, context]);

  useEffect(() => {
    if (!ready) return;
    void load();
    const interval = setInterval(() => { void load(); }, REFRESH_INTERVAL_MS);
    const subscription = AppState.addEventListener("change", status => {
      if (status === "active") {
        setState(previous => restrictTeamSnapshot(previous, effectiveTeamEdition(fallbackEdition, restriction.current.edition), context, Date.now()));
        void load();
      }
    });
    return () => {
      clearInterval(interval);
      subscription.remove();
      const flight = active.current;
      if (flight?.key === key) { active.current = null; flight.controller.abort(); }
    };
  }, [load, ready, key, fallbackEdition, context]);

  // Exact boundaries even without a new response (plus AppState resume above).
  useEffect(() => {
    if (state.origin === null) return;
    const age = Date.now() - state.origin;
    const boundary = state.source === "live" && age < TEAM_FRESH_MS ? TEAM_FRESH_MS : TEAM_MAX_AGE_MS;
    const timer = setTimeout(() => setState(previous => restrictTeamSnapshot(previous,
      effectiveTeamEdition(fallbackEdition, restriction.current.edition), context, Date.now())), Math.max(0, boundary - age));
    return () => clearTimeout(timer);
  }, [state.origin, state.source, fallbackEdition, context]);

  const safe = ready
    ? restrictTeamSnapshot(state, allowedEdition, context, Date.now())
    : builtin("whitelab", context, false);
  return { team: safe.team, departments: safe.departments, edition: safe.edition,
    source: safe.source, loading: safe.loading, error: safe.error, refresh: () => { void load(); } };
}

/** Copy local to directory screens; do not change global locale contracts. */
export function directoryCopy(language: string) {
  const copy = {
    nl: { agents: "agents", core: "Kernteam", empty: "Geen agents in deze lijst", emptySub: "Geen teamgegevens beschikbaar voor deze afdeling.", refreshing: "Vernieuwen…", error: "Vernieuwen mislukt; bronstatus ongewijzigd.", auth: "MC-toegang ontbreekt of is geweigerd.", stale: "Vorige MC-lijst · geen actuele activiteit", live: "Live directory via MC", details: "Details" },
    de: { agents: "Agents", core: "Kernteam", empty: "Keine Agents in dieser Liste", emptySub: "Keine Teamdaten für diese Abteilung verfügbar.", refreshing: "Wird aktualisiert…", error: "Aktualisierung fehlgeschlagen; Quellenstatus unverändert.", auth: "MC-Zugriff fehlt oder wurde verweigert.", stale: "Vorherige MC-Liste · keine aktuelle Aktivität", live: "Live-Verzeichnis über MC", details: "Details" },
    en: { agents: "agents", core: "Core team", empty: "No agents in this list", emptySub: "No team data available for this department.", refreshing: "Refreshing…", error: "Refresh failed; source status unchanged.", auth: "MC access is missing or was denied.", stale: "Previous MC list · no current activity", live: "Live directory via MC", details: "Details" },
  };
  return copy[language as keyof typeof copy] ?? copy.nl;
}
