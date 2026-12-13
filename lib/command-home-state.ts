// Command's existing wire shapes only. Public cloud health is not an auth signal.
export type CommandApproval = { id: string; agent: string; action: string; time: string };
export type ApprovalDecision = "approve" | "reject";
export type ApprovalOutcome = { state: "confirmed" | "failed" | "auth" | "unknown"; message?: string };
export type CloudReachability = "unknown" | "online" | "degraded" | "offline";

type RecordValue = Record<string, unknown>;
const record = (value: unknown): value is RecordValue => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max = 4000): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= max;
const optionalText = (value: unknown, max = 4000): value is string | undefined => value === undefined || (typeof value === "string" && value.length <= max);

export function parseCommandApprovals(value: unknown): CommandApproval[] | null {
  if (!Array.isArray(value) || value.length > 500) return null;
  const seen = new Set<string>();
  const result: CommandApproval[] = [];
  for (const item of value) {
    if (!record(item) || !text(item.id, 256) || ["a1", "a2"].includes(item.id) || seen.has(item.id)
      || !text(item.agent, 160) || !text(item.action, 8000) || !text(item.time, 160)) return null;
    seen.add(item.id);
    result.push({ id: item.id, agent: item.agent, action: item.action, time: item.time });
  }
  return result;
}

export function reconcileCommandApprovals(
  list: CommandApproval[] | null,
  retained: Record<string, CommandApproval>,
  confirmed: ReadonlySet<string>,
): CommandApproval[] {
  return [...new Map([
    ...(list ?? []).map(item => [item.id, item] as const),
    ...Object.values(retained).map(item => [item.id, item] as const),
  ]).values()].filter(item => !confirmed.has(item.id));
}

export function isCommandAuthError(error: unknown): boolean {
  // tRPC wraps a local headers() rejection in TRPCClientError.cause without
  // server data. Inspect a bounded chain, never fuzzy-match network prose.
  const visited = new Set<unknown>();
  let current = error;
  for (let depth = 0; depth < 5 && record(current) && !visited.has(current); depth++) {
    visited.add(current);
    const data = record(current.data) ? current.data : {};
    if ([current.code, data.code].some(code => code === "UNAUTHORIZED" || code === "FORBIDDEN")
      || [current.status, current.statusCode, data.httpStatus].some(status => status === 401 || status === 403)
      || current.message === "MC_DEVICE_SESSION_REQUIRED" || current.message === "MC_DEVICE_SESSION_FORBIDDEN") return true;
    current = current.cause;
  }
  return false;
}

export function parseApprovalOutcome(value: unknown, id: string, action: ApprovalDecision): ApprovalOutcome {
  if (!record(value)) return { state: "unknown" };
  if (isCommandAuthError(value) || (record(value.error) && isCommandAuthError(value.error))) return { state: "auth" };
  // A fulfilled promise or a generated reply is not processing confirmation.
  if (value.success === true && value.approvalId === id && value.action === action) {
    return { state: "confirmed", ...(text(value.higginsResponse, 12000) ? { message: value.higginsResponse } : {}) };
  }
  if (value.success === false) return { state: "failed" };
  return { state: "unknown" };
}

/** One ordinary mutation only: no retry, no fallback, and no unconfirmed removal. */
export async function performCommandApproval(
  item: CommandApproval,
  action: ApprovalDecision,
  mutate: () => Promise<unknown>,
): Promise<ApprovalOutcome> {
  if (!parseCommandApprovals([item])) return { state: "failed" };
  try { return parseApprovalOutcome(await mutate(), item.id, action); }
  catch (error) { return { state: isCommandAuthError(error) ? "auth" : "unknown" }; }
}

export function parseCloudReachability(value: unknown): CloudReachability {
  if (!record(value) || typeof value.mcCloudReachable !== "boolean") return "unknown";
  const circuit = record(value.circuitBreaker) ? value.circuitBreaker.state : undefined;
  if (circuit === "OPEN" || circuit === "HALF_OPEN") return "degraded";
  return value.mcCloudReachable ? "online" : "offline";
}

export async function readCommandCloudHealth(response: { json: () => Promise<unknown> }): Promise<CloudReachability> {
  // Deliberately no response.ok gate: the existing 503 body carries circuit state.
  return parseCloudReachability(await response.json());
}

export type CommandMorningBrief = { brief: string; date?: string; generatedAt?: string };
export function parseCommandMorningBrief(value: unknown): CommandMorningBrief | null {
  if (!record(value) || typeof value.brief !== "string" || value.brief.length > 40000
    || !optionalText(value.date, 500) || !optionalText(value.generatedAt, 100)) return null;
  return { brief: value.brief, date: value.date, generatedAt: value.generatedAt };
}

export type CommandWeather = {
  temperature: number; feelsLike: number; tempMax: number; tempMin: number;
  windSpeed: number; humidity: number; uvIndex: number; precipitation: number;
  description: string; icon: string; location: string;
};
export function commandWeatherIcon(icon: string): string {
  const semantic: Record<string, string> = {
    sunny: "☀️", "partly-sunny": "🌤️", cloudy: "☁️", rainy: "🌧️",
    snow: "❄️", thunderstorm: "⛈️",
  };
  return semantic[icon] ?? icon;
}
export type CommandDailyBrief = {
  weather: CommandWeather | null; worldNews: string[]; techNews: string[];
  quote: { text: string; author?: string } | null; generatedAt?: string;
};
export function parseCommandDailyBrief(value: unknown): CommandDailyBrief | null {
  if (!record(value)) return null;
  const headlines = (items: unknown): items is string[] => Array.isArray(items) && items.length <= 100 && items.every(item => text(item, 8000));
  // MC's current compatibility route explicitly returns null for sources that
  // are not connected. That is not a malformed response or an empty news feed.
  const worldNews = value.worldNews === null ? [] : value.worldNews;
  const techNews = value.techNews === null ? [] : value.techNews;
  if (!headlines(worldNews) || !headlines(techNews) || !optionalText(value.generatedAt, 100)) return null;
  let weather: CommandWeather | null = null;
  if (value.weather != null) {
    const w = value.weather;
    const numbers = ["temperature", "feelsLike", "tempMax", "tempMin", "windSpeed", "humidity", "uvIndex", "precipitation"];
    if (!record(w) || !numbers.every(key => typeof w[key] === "number" && Number.isFinite(w[key]))
      || !text(w.description, 1000) || !text(w.icon, 100) || !text(w.location, 500)
      || (w.humidity as number) < 0 || (w.humidity as number) > 100
      || (w.windSpeed as number) < 0 || (w.uvIndex as number) < 0 || (w.precipitation as number) < 0) return null;
    weather = w as CommandWeather;
  }
  let quote: CommandDailyBrief["quote"] = null;
  if (value.quote != null) {
    if (!record(value.quote) || !text(value.quote.text, 12000) || !optionalText(value.quote.author, 1000)) return null;
    quote = { text: value.quote.text, author: value.quote.author };
  }
  return { weather, worldNews, techNews, quote, generatedAt: value.generatedAt };
}

export function commandChatPrefill(context: string) {
  return { pathname: "/chat" as const, params: { prefill: context } };
}

export function commandHomeCopy(language: string) {
  const nl = {
    loading: "Laden…", empty: "Geen gegevens beschikbaar.", unavailable: "Kan niet laden. De gegevens zijn niet bevestigd.",
    contract: "Ongeldig antwoord van MC. Geen actie uitgevoerd.", auth: "MC-aanmelding vereist of geweigerd. Cloudbereikbaarheid is geen aanmelding.",
    unknown: "Ontvangst onbekend. Niet opnieuw verstuurd; deze kaart blijft staan. Controleer de MC-status voordat u opnieuw beslist.",
    failed: "Niet bevestigd als verwerkt. De kaart blijft staan; de beslissing is niet opnieuw verstuurd.",
    confirmed: "Verwerking bevestigd door MC.", processing: "Beslissing wordt verzonden…",
    examples: "Vaste voorbeelden — geen actuele persoonlijke status", cloud: "Cloud", unknownCloud: "Onbekend", degraded: "Beperkt",
    cloudNote: "Cloudbereikbaarheid, geen bewijs van MC-aanmelding.", discuss: "Bespreek deze briefing met mij:",
    connect: "MC veilig koppelen", quoteTitle: "Spreuk van de dag",
    noSource: "Niet beschikbaar in de MC-gegevensbron.",
    weatherUnavailable: "Weer tijdelijk niet beschikbaar. Probeer later opnieuw.",
  };
  const de: typeof nl = {
    loading: "Wird geladen…", empty: "Keine Daten verfügbar.", unavailable: "Laden fehlgeschlagen. Die Daten sind nicht bestätigt.",
    contract: "Ungültige MC-Antwort. Keine Aktion ausgeführt.", auth: "MC-Anmeldung erforderlich oder verweigert. Cloud-Erreichbarkeit ist keine Anmeldung.",
    unknown: "Empfang unbekannt. Nicht erneut gesendet; die Karte bleibt erhalten. Prüfen Sie vor einer neuen Entscheidung den MC-Status.",
    failed: "Verarbeitung nicht bestätigt. Die Karte bleibt erhalten; die Entscheidung wurde nicht erneut gesendet.",
    confirmed: "Verarbeitung durch MC bestätigt.", processing: "Entscheidung wird gesendet…",
    examples: "Feste Beispiele — kein aktueller persönlicher Status", cloud: "Cloud", unknownCloud: "Unbekannt", degraded: "Eingeschränkt",
    cloudNote: "Cloud-Erreichbarkeit, kein Nachweis einer MC-Anmeldung.", discuss: "Besprechen Sie dieses Briefing mit mir:",
    connect: "MC sicher verbinden", quoteTitle: "Spruch des Tages",
    noSource: "In der MC-Datenquelle nicht verfügbar.",
    weatherUnavailable: "Wetter vorübergehend nicht verfügbar. Versuchen Sie es später erneut.",
  };
  const en: typeof nl = {
    loading: "Loading…", empty: "No data available.", unavailable: "Unable to load. Data has not been confirmed.",
    contract: "Invalid MC response. No action performed.", auth: "MC sign-in required or denied. Cloud reachability is not sign-in.",
    unknown: "Receipt unknown. Not resent; this card is retained. Check the MC status before deciding again.",
    failed: "Processing not confirmed. This card is retained; the decision has not been resent.",
    confirmed: "Processing confirmed by MC.", processing: "Sending decision…",
    examples: "Fixed examples — not current personal status", cloud: "Cloud", unknownCloud: "Unknown", degraded: "Degraded",
    cloudNote: "Cloud reachability, not proof of MC sign-in.", discuss: "Discuss this briefing with me:",
    connect: "Securely connect MC", quoteTitle: "Quote of the day",
    noSource: "Not available in the MC data source.",
    weatherUnavailable: "Weather temporarily unavailable. Try again later.",
  };
  return language === "de" ? de : language === "en" ? en : nl;
}
