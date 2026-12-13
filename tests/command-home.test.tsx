import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nl } from "../lib/i18n/nl";
import {
  commandChatPrefill, commandHomeCopy, commandWeatherIcon, isCommandAuthError, parseApprovalOutcome,
  parseCloudReachability, parseCommandApprovals, parseCommandDailyBrief, parseCommandMorningBrief,
  performCommandApproval, readCommandCloudHealth, reconcileCommandApprovals,
} from "../lib/command-home-state";

const fixture = vi.hoisted(() => ({
  approvals: { data: undefined as unknown, isLoading: true, isSuccess: false, isError: false, error: null as unknown },
  brief: { data: undefined as unknown, isLoading: true, isSuccess: false, isError: false, error: null as unknown },
  daily: { data: undefined as unknown, isLoading: true, isSuccess: false, isError: false, error: null as unknown },
  mutate: vi.fn(), invalidate: vi.fn(), push: vi.fn(), buttons: [] as any[],
  effects: [] as Array<() => void | (() => void)>, cleanup: [] as Array<() => void>, animationStop: vi.fn(),
  animationStart: vi.fn(),
  mutationOptions: null as unknown, approvalInput: null as unknown,
  storage: new Map<string, string>(), storageFailure: false, owner: "synthetic-owner-A", epoch: 0, authGeneration: 0,
  session: vi.fn(), listeners: new Set<() => void>(),
}));
// SSR supplies the real React hook state/refs. Effects are explicitly activated
// only in handler/lifecycle tests; this is not a browser or native mount claim.
vi.mock("react", async importOriginal => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, useEffect: (effect: () => void | (() => void), deps: unknown[]) => {
    fixture.effects.push(effect);
    actual.useEffect(effect, deps);
  } };
});
vi.mock("react-native", () => {
  const View = ({ children }: any) => React.createElement("div", null, children);
  return {
    View, ScrollView: View, Text: ({ children }: any) => React.createElement("span", null, children),
    Pressable: (props: any) => {
      fixture.buttons.push(props);
      return React.createElement("button", { disabled: props.disabled, "aria-label": props.accessibilityLabel }, props.children);
    },
    Platform: { OS: "web" }, StyleSheet: { create: (value: any) => value },
    Animated: {
      Value: class { constructor(_: number) {} }, View,
      loop: () => ({ start: fixture.animationStart, stop: fixture.animationStop }), sequence: vi.fn(), timing: vi.fn(),
    },
    useWindowDimensions: () => ({ width: 390, fontScale: 1 }),
  };
});
vi.mock("expo-router", () => ({ useRouter: () => ({ push: fixture.push }) }));
vi.mock("@/components/screen-container", () => ({ ScreenContainer: ({ children }: any) => children }));
vi.mock("@/components/app-background", () => ({ AppBackground: ({ children }: any) => children }));
vi.mock("@/components/higgins-avatar", () => ({ HigginsAvatar: () => null }));
vi.mock("@/components/language-switcher", () => ({ LanguageSwitcher: () => null }));
vi.mock("@/app/onboarding", () => ({ USER_NAME_KEY: "fixture-name-key" }));
vi.mock("@react-native-async-storage/async-storage", () => ({ default: {
  getItem: vi.fn(async (key: string) => fixture.storage.get(key) ?? null),
  setItem: vi.fn(async (key: string, value: string) => { if (fixture.storageFailure) throw new Error("synthetic storage failure"); fixture.storage.set(key, value); }),
} }));
vi.mock("@/lib/command-task-runtime", () => ({ commandSession: fixture.session }));
vi.mock("@/lib/_core/auth", () => ({
  getAuthGeneration: () => fixture.authGeneration,
  subscribeAuthChanges: (listener: () => void) => { fixture.listeners.add(listener); return () => fixture.listeners.delete(listener); },
}));
vi.mock("@/lib/mc-device-session-runtime", () => ({ mcDeviceSessions: {
  getSessionEpoch: () => fixture.epoch,
  subscribeSessionChanges: (listener: () => void) => { fixture.listeners.add(listener); return () => fixture.listeners.delete(listener); },
} }));
vi.mock("expo-haptics", () => ({ impactAsync: vi.fn(), notificationAsync: vi.fn() }));
vi.mock("@/lib/language-provider", () => ({ useLanguage: () => ({ t: nl, language: "nl" }) }));
vi.mock("@/lib/mobile-layout", async () => import("../lib/mobile-layout"));
vi.mock("@/constants/oauth", () => ({ getApiBaseUrl: () => "https://fixture.invalid" }));
vi.mock("@/lib/trpc", () => ({ trpc: {
  useUtils: () => ({ higgins: { getPendingApprovals: { invalidate: fixture.invalidate } } }),
  higgins: {
    morningBrief: { useQuery: () => fixture.brief },
    dailyBriefing: { useQuery: () => fixture.daily },
    getPendingApprovals: { useQuery: (input: unknown) => { fixture.approvalInput = input; return fixture.approvals; } },
    processApproval: { useMutation: (options: unknown) => { fixture.mutationOptions = options; return { mutateAsync: fixture.mutate, isPending: false }; } },
  },
} }));

import DashboardScreen from "../app/(tabs)/index";

const approval = { id: "fixture-approval-42", agent: "Fixture Agent", action: "Synthetic decision only", time: "2026-12-12T12:00:00Z" };
const weather = {
  temperature: 7, feelsLike: 5, tempMax: 9, tempMin: 2, windSpeed: 4, humidity: 70,
  uvIndex: 1, precipitation: 0, description: "Fixture weather", icon: "sun", location: "Fixture location",
};
const daily = { weather, worldNews: ["Fixture world headline"], techNews: ["Fixture tech headline"], quote: { text: "Fixture quote" }, generatedAt: "2026-12-12T12:00:00Z" };
function success(query: typeof fixture.approvals, data: unknown) {
  Object.assign(query, { data, isLoading: false, isSuccess: true, isError: false });
}

beforeEach(() => {
  fixture.buttons = [];
  fixture.effects = []; fixture.cleanup = []; fixture.animationStop.mockReset(); fixture.animationStart.mockReset();
  fixture.mutationOptions = null; fixture.approvalInput = null;
  fixture.storage.clear(); fixture.storageFailure = false; fixture.owner = "synthetic-owner-A"; fixture.epoch = 0; fixture.authGeneration = 0;
  fixture.listeners.clear(); fixture.session.mockReset().mockImplementation(async () => ({ owner: fixture.owner, headers: { "x-higgins-device-session": "synthetic fixture" } }));
  fixture.mutate.mockReset(); fixture.invalidate.mockReset(); fixture.push.mockReset();
  fixture.invalidate.mockResolvedValue(undefined);
  for (const query of [fixture.approvals, fixture.brief, fixture.daily]) {
    Object.assign(query, { data: undefined, isLoading: true, isSuccess: false, isError: false, error: null });
  }
});

afterEach(() => {
  fixture.cleanup.reverse().forEach(cleanup => cleanup());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function activateScreenEffects() {
  vi.useFakeTimers();
  globalThis.fetch = vi.fn(async () => ({ json: async () => ({ mcCloudReachable: false, circuitBreaker: { state: "HALF_OPEN" } }) })) as unknown as typeof fetch;
  fixture.cleanup = fixture.effects.map(effect => effect()).filter((cleanup): cleanup is () => void => typeof cleanup === "function");
}

describe("Command home: real screen with isolated boundary fixtures", () => {
  it("never offers example approvals during initial loading", () => {
    const html = renderToStaticMarkup(<DashboardScreen />);
    expect(html).not.toContain(nl.dashboard.approvalNathalieAction);
    expect(html).not.toContain(nl.dashboard.approvalWarrenAction);
    expect(fixture.buttons.filter(button => button.accessibilityLabel?.includes(nl.dashboard.approve))).toHaveLength(0);
    expect(html).toContain("Laden");
  });
  it("does not present public cloud reachability as established online login on initial render", () => {
    const html = renderToStaticMarkup(<DashboardScreen />);
    expect(html).not.toContain(`>${nl.common.online}<`);
    expect(html).toContain("Cloud");
  });
  it("renders a confirmed empty list honestly instead of inserting demo cards", () => {
    success(fixture.approvals, []);
    const html = renderToStaticMarkup(<DashboardScreen />);
    expect(html).toContain(nl.dashboard.noApprovals);
    expect(fixture.buttons.some(button => button.accessibilityLabel?.startsWith(`${nl.dashboard.approve}:`))).toBe(false);
  });
  it.each([{}, null, [null], [{ ...approval, action: {} }], [{ ...approval, id: "a1" }], [{ ...approval, id: "a2" }]])("shows an invalid approval contract without a usable decision for %j", data => {
    success(fixture.approvals, data);
    const html = renderToStaticMarkup(<DashboardScreen />);
    expect(html).toContain(commandHomeCopy("nl").contract);
    expect(fixture.buttons.some(button => button.accessibilityLabel?.startsWith(`${nl.dashboard.approve}:`))).toBe(false);
    expect(fixture.mutate).not.toHaveBeenCalled();
  });
  it.each([401, 403])("shows %i auth denial separately from reachability", status => {
    Object.assign(fixture.approvals, { isLoading: false, isError: true, error: { data: { httpStatus: status } } });
    const html = renderToStaticMarkup(<DashboardScreen />);
    expect(html).toContain(commandHomeCopy("nl").auth);
    expect(html).not.toContain(nl.dashboard.noApprovals);
    expect(fixture.mutate).not.toHaveBeenCalled();
  });
  it("disables stale cached decisions while a list refresh has an error", () => {
    success(fixture.approvals, [approval]);
    Object.assign(fixture.approvals, { isError: true, error: new Error("fixture failure") });
    const html = renderToStaticMarkup(<DashboardScreen />);
    const decisions = fixture.buttons.filter(button => button.accessibilityLabel?.includes(approval.action));
    expect(html).toContain(approval.action);
    expect(html).toContain(commandHomeCopy("nl").unavailable);
    expect(decisions).toHaveLength(2);
    expect(decisions.every(button => button.disabled && button.accessibilityState.disabled)).toBe(true);
  });
  it("renders the exact list and explicit busy/disabled/button semantics", () => {
    success(fixture.approvals, [approval]);
    const html = renderToStaticMarkup(<DashboardScreen />);
    expect(html).toContain(approval.agent);
    expect(html).toContain(approval.action);
    const decisions = fixture.buttons.filter(button => button.accessibilityLabel?.includes(approval.action));
    expect(decisions).toHaveLength(2);
    expect(decisions.every(button => button.accessibilityRole === "button" && button.disabled === false && button.accessibilityState.busy === false)).toBe(true);
    expect(fixture.buttons.filter(button => "expanded" in (button.accessibilityState ?? {}))).toHaveLength(3);
  });
  it.each([null, { brief: {} }, { brief: "text", date: {} }])("renders malformed morning briefing safely for %j", data => {
    success(fixture.brief, data);
    const html = renderToStaticMarkup(<DashboardScreen />);
    expect(html).toContain(commandHomeCopy("nl").contract);
    expect(html).not.toContain(`>${nl.dashboard.morningBriefingNew}<`);
    expect(fixture.buttons.find(button => button.accessibilityLabel === nl.dashboard.discussWithHiggins).disabled).toBe(true);
  });
  it("renders briefing failure and empty text without a false NEW badge", () => {
    success(fixture.brief, { brief: "" });
    const empty = renderToStaticMarkup(<DashboardScreen />);
    expect(empty).toContain(commandHomeCopy("nl").empty);
    Object.assign(fixture.brief, { isError: true, error: { code: "FORBIDDEN" } });
    expect(renderToStaticMarkup(<DashboardScreen />)).toContain(commandHomeCopy("nl").auth);
  });
  it.each([
    { ...daily, worldNews: {} }, { ...daily, techNews: "not an array" },
    { ...daily, quote: { text: {} } }, { ...daily, weather: { temperature: {} } },
  ])("does not crash or render untrusted objects from a malformed daily briefing", data => {
    success(fixture.daily, data);
    const html = renderToStaticMarkup(<DashboardScreen />);
    expect(html).toContain(commandHomeCopy("nl").contract);
    expect(html).not.toContain("[object Object]");
  });
  it("renders validated weather and quote without requiring an author", () => {
    success(fixture.daily, daily);
    const html = renderToStaticMarkup(<DashboardScreen />);
    expect(html).toContain(weather.description);
    expect(html).toContain(daily.quote.text);
    expect(html).not.toContain("undefined");
  });
  it("accepts the actual MC nullable news contract and preserves its quote", () => {
    const mc = { weather: null, worldNews: null, techNews: null, quote: { text: "MC wire quote", author: "MC wire author" } };
    success(fixture.daily, mc);
    const parsed = parseCommandDailyBrief(mc);
    expect(parsed).not.toBeNull();
    expect(parsed?.worldNews).toEqual([]);
    expect(parsed?.techNews).toEqual([]);
    const html = renderToStaticMarkup(<DashboardScreen />);
    expect(html).toContain(mc.quote.text);
    expect(html).toContain(mc.quote.author);
    expect(html).toContain("Niet beschikbaar in de MC-gegevensbron.");
    expect(html).not.toContain(commandHomeCopy("nl").contract);
    expect(html).not.toContain(commandHomeCopy("nl").unavailable);
  });
  it("distinguishes actual weather-source failure from an unconnected source and retains the quote", () => {
    success(fixture.daily, { weather: null, worldNews: null, techNews: null,
      quote: daily.quote, weatherSource: { provider: "open-meteo", status: "unavailable", error: "WEATHER_TIMEOUT" } });
    const html = renderToStaticMarkup(<DashboardScreen />);
    expect(html).toContain(commandHomeCopy("nl").weatherUnavailable);
    expect(html).toContain(daily.quote.text);
    expect(html).not.toContain(commandHomeCopy("nl").contract);
  });
  it.each(["sunny", "partly-sunny", "cloudy", "rainy", "snow", "thunderstorm"])("renders semantic MC weather icon %s as an actual symbol", icon => {
    expect(commandWeatherIcon(icon)).not.toBe(icon);
    success(fixture.daily, { ...daily, weather: { ...weather, icon } });
    expect(renderToStaticMarkup(<DashboardScreen />)).toContain(commandWeatherIcon(icon));
  });
  it("keeps the quote section visible on an actual daily transport failure", () => {
    Object.assign(fixture.daily, { isLoading: false, isError: true, error: new Error("fixture network failure") });
    const html = renderToStaticMarkup(<DashboardScreen />);
    expect(html).toContain("Spreuk van de dag");
    expect(html).toContain(commandHomeCopy("nl").unavailable);
  });
  it("shows local device-session denial as authentication with a working existing Settings action", () => {
    Object.assign(fixture.brief, { isLoading: false, isError: true, error: new Error("MC_DEVICE_SESSION_REQUIRED") });
    const html = renderToStaticMarkup(<DashboardScreen />);
    expect(html).toContain(commandHomeCopy("nl").auth);
    const connect = fixture.buttons.find(button => button.accessibilityLabel === "MC veilig koppelen");
    expect(connect).toBeDefined();
    connect.onPress();
    expect(fixture.push).toHaveBeenCalledWith("/settings");
    expect(fixture.mutate).not.toHaveBeenCalled();
  });
  it.each([
    "qcDailyBrief", "qcPlanMeeting", "qcSendReport", "qcDelegateEmail", "qcSearchInfo", "qcQuickAction",
  ] as const)("prefills the existing chat route for quick action %s without sending", key => {
    renderToStaticMarkup(<DashboardScreen />);
    const button = fixture.buttons.find(button => button.accessibilityLabel === nl.dashboard[key]);
    button.onPress();
    expect(fixture.push).toHaveBeenCalledTimes(1);
    expect(fixture.push).toHaveBeenCalledWith(commandChatPrefill(nl.dashboard[key]));
    expect(fixture.mutate).not.toHaveBeenCalled();
    expect(fixture.push.mock.calls[0][0].params).not.toHaveProperty("startMeeting");
  });
  it.each(["prio1", "prio2", "prio3"] as const)("retains selected priority context and its example label: %s", key => {
    const html = renderToStaticMarkup(<DashboardScreen />);
    expect(html.split(`>${commandHomeCopy("nl").examples}<`)).toHaveLength(3);
    const button = fixture.buttons.find(button => button.accessibilityLabel?.endsWith(`: ${nl.dashboard[key]}`));
    button.onPress();
    expect(fixture.push.mock.calls[0][0].params.prefill).toContain(nl.dashboard[key]);
    expect(fixture.push.mock.calls[0][0].params.prefill).toContain(commandHomeCopy("nl").examples);
    expect(fixture.mutate).not.toHaveBeenCalled();
  });
  it("passes the displayed briefing to existing chat-prefill and leaves sending to the user", () => {
    success(fixture.brief, { brief: "Synthetic morning briefing", date: "12 December" });
    renderToStaticMarkup(<DashboardScreen />);
    fixture.buttons.find(button => button.accessibilityLabel === nl.dashboard.discussWithHiggins).onPress();
    expect(fixture.push).toHaveBeenCalledTimes(1);
    expect(fixture.push).toHaveBeenCalledWith(commandChatPrefill(`${commandHomeCopy("nl").discuss}\n\nSynthetic morning briefing`));
    expect(fixture.mutate).not.toHaveBeenCalled();
  });
  it("opens the generic chat CTA without auto-send or recording parameters", () => {
    renderToStaticMarkup(<DashboardScreen />);
    fixture.buttons.find(button => button.accessibilityLabel === nl.dashboard.speakWithHiggins).onPress();
    expect(fixture.push).toHaveBeenCalledTimes(1);
    expect(fixture.push).toHaveBeenCalledWith("/chat");
    expect(fixture.mutate).not.toHaveBeenCalled();
  });
});

describe("Command real handlers and explicitly controlled lifecycle effects", () => {
  it.each(["approve", "reject"] as const)("confirms %s once, then invalidates the existing list input", async action => {
    success(fixture.approvals, [approval]);
    fixture.mutate.mockResolvedValue({ success: true, approvalId: approval.id, action });
    renderToStaticMarkup(<DashboardScreen />);
    activateScreenEffects();
    const label = nl.dashboard[action === "approve" ? "approve" : "reject"];
    const button = fixture.buttons.find(button => button.accessibilityLabel?.startsWith(`${label}:`));
    await button.onPress();
    expect(fixture.mutationOptions).toEqual({ retry: false });
    expect(fixture.mutate).toHaveBeenCalledTimes(1);
    expect(fixture.mutate).toHaveBeenCalledWith({ approvalId: approval.id, action, agentName: approval.agent, actionDescription: approval.action, userName: undefined });
    expect(fixture.invalidate).toHaveBeenCalledTimes(1);
    expect(fixture.invalidate).toHaveBeenCalledWith(fixture.approvalInput);
    await button.onPress();
    expect(fixture.mutate).toHaveBeenCalledTimes(1);
  });
  it.each(["false", "malformed", "wrong-id", "auth", "timeout"])("does not invalidate or resend an unconfirmed %s decision", async kind => {
    success(fixture.approvals, [approval]);
    if (kind === "auth") fixture.mutate.mockRejectedValue({ data: { httpStatus: 401 } });
    else if (kind === "timeout") fixture.mutate.mockRejectedValue(new Error("Fixture timeout"));
    else fixture.mutate.mockResolvedValue(kind === "false" ? { success: false } : kind === "wrong-id" ? { success: true, approvalId: "wrong", action: "approve" } : null);
    renderToStaticMarkup(<DashboardScreen />);
    activateScreenEffects();
    const button = fixture.buttons.find(button => button.accessibilityLabel?.startsWith(`${nl.dashboard.approve}:`));
    await button.onPress();
    await button.onPress();
    expect(fixture.mutate).toHaveBeenCalledTimes(1);
    expect(fixture.invalidate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fixture.mutate).toHaveBeenCalledTimes(1);
    expect(fixture.invalidate).not.toHaveBeenCalled();
  });
  it("blocks simultaneous opposing taps and ignores a confirmed response arriving after cleanup", async () => {
    success(fixture.approvals, [approval]);
    let resolve!: (value: unknown) => void;
    fixture.mutate.mockImplementation(() => new Promise(done => { resolve = done; }));
    renderToStaticMarkup(<DashboardScreen />);
    activateScreenEffects();
    const approve = fixture.buttons.find(button => button.accessibilityLabel?.startsWith(`${nl.dashboard.approve}:`));
    const reject = fixture.buttons.find(button => button.accessibilityLabel?.startsWith(`${nl.dashboard.reject}:`));
    const pending = approve.onPress();
    await reject.onPress();
    for (let index = 0; index < 32; index++) await Promise.resolve();
    expect(fixture.mutate).toHaveBeenCalledTimes(1);
    fixture.cleanup.reverse().forEach(cleanup => cleanup()); fixture.cleanup = [];
    resolve({ success: true, approvalId: approval.id, action: "approve" });
    await pending;
    expect(fixture.invalidate).not.toHaveBeenCalled();
    expect(fixture.animationStop).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("polls health at bounded intervals, stops animation/poll/timeout on cleanup, and makes no decision during polling", async () => {
    renderToStaticMarkup(<DashboardScreen />);
    activateScreenEffects();
    await vi.advanceTimersByTimeAsync(0);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    fixture.cleanup.reverse().forEach(cleanup => cleanup()); fixture.cleanup = [];
    await vi.advanceTimersByTimeAsync(90_000);
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    expect(fixture.animationStop).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
    expect(fixture.invalidate).not.toHaveBeenCalled();
    expect(fixture.mutate).not.toHaveBeenCalled();
  });
});

describe("Command production parsers and approval state", () => {
  it("validates the exact existing array, including empty, and rejects duplicate/demo IDs", () => {
    expect(parseCommandApprovals([])).toEqual([]);
    expect(parseCommandApprovals([approval])).toEqual([approval]);
    expect(parseCommandApprovals([approval, approval])).toBeNull();
    for (const data of [{}, null, [null], [{ ...approval, time: 123 }], [{ ...approval, agent: " " }], [{ ...approval, id: "a1" }], [{ ...approval, id: "a2" }]]) {
      expect(parseCommandApprovals(data)).toBeNull();
    }
  });
  it.each(["approve", "reject"] as const)("requires success===true plus the matching approval and decision for %s", action => {
    expect(parseApprovalOutcome({ success: true, approvalId: approval.id, action, higginsResponse: "Fixture confirmed" }, approval.id, action)).toEqual({ state: "confirmed", message: "Fixture confirmed" });
    for (const response of [null, {}, { success: "true" }, { success: true }, { success: true, approvalId: "other", action }, { success: true, approvalId: approval.id, action: action === "approve" ? "reject" : "approve" }]) {
      expect(parseApprovalOutcome(response, approval.id, action).state).toBe("unknown");
    }
  });
  it("never counts success:false or generated confirmation prose as completion", () => {
    expect(parseApprovalOutcome({ success: false, higginsResponse: "Action processed" }, approval.id, "approve").state).toBe("failed");
    expect(parseApprovalOutcome({ higginsResponse: "Action processed" }, approval.id, "approve").state).toBe("unknown");
  });
  it.each([401, 403, 409, 429, 500, 502, 503, 504])("retains a thrown %i outcome without a second ordinary mutation", async status => {
    const mutate = vi.fn(async () => { throw { data: { httpStatus: status } }; });
    const result = await performCommandApproval(approval, "approve", mutate);
    expect(result.state).toBe(status === 401 || status === 403 ? "auth" : "unknown");
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(reconcileCommandApprovals(null, { [approval.id]: approval }, new Set())).toEqual([approval]);
  });
  it.each(["network", "timeout", "abort"])("does not retry an uncertain %s outcome", async name => {
    const mutate = vi.fn(async () => { const error = new Error(name); error.name = name; throw error; });
    expect((await performCommandApproval(approval, "reject", mutate)).state).toBe("unknown");
    expect(mutate).toHaveBeenCalledTimes(1);
  });
  it("keeps an unresolved request unresolved and sends it only once", async () => {
    let resolve!: (value: unknown) => void;
    const mutate = vi.fn(() => new Promise<unknown>(done => { resolve = done; }));
    const outcome = performCommandApproval(approval, "approve", mutate);
    expect(mutate).toHaveBeenCalledTimes(1);
    resolve({ success: true, approvalId: approval.id, action: "approve" });
    expect(await outcome).toEqual({ state: "confirmed" });
  });
  it("rejects a demo approval before reaching even the isolated mutation boundary", async () => {
    const mutate = vi.fn(async () => ({ success: true }));
    expect(await performCommandApproval({ ...approval, id: "a1" }, "approve", mutate)).toEqual({ state: "failed" });
    expect(mutate).not.toHaveBeenCalled();
  });
  it("retains the attempted card through malformed/empty lists and suppresses stale confirmed IDs", () => {
    const retained = { [approval.id]: approval };
    expect(reconcileCommandApprovals(null, retained, new Set())).toEqual([approval]);
    expect(reconcileCommandApprovals([], retained, new Set())).toEqual([approval]);
    expect(reconcileCommandApprovals([approval], retained, new Set())).toEqual([approval]);
    expect(reconcileCommandApprovals([approval], {}, new Set([approval.id]))).toEqual([]);
  });
  it.each([null, {}, { mcCloudReachable: "true" }])("starts from unknown for an invalid cloud contract: %j", data => {
    expect(parseCloudReachability(data)).toBe("unknown");
  });
  it.each(["OPEN", "HALF_OPEN"])("prioritizes circuit %s over apparent public reachability", state => {
    expect(parseCloudReachability({ mcCloudReachable: true, circuitBreaker: { state } })).toBe("degraded");
    expect(parseCloudReachability({ mcCloudReachable: false, circuitBreaker: { state } })).toBe("degraded");
  });
  it("reads a 503 health body instead of dropping its circuit state", async () => {
    const json = vi.fn(async () => ({ mcCloudReachable: false, circuitBreaker: { state: "HALF_OPEN" } }));
    const response = { ok: false, status: 503, json };
    expect(await readCommandCloudHealth(response)).toBe("degraded");
    expect(json).toHaveBeenCalledTimes(1);
    expect(parseCloudReachability({ mcCloudReachable: true, circuitBreaker: { state: "CLOSED" } })).toBe("online");
    expect(parseCloudReachability({ mcCloudReachable: false, circuitBreaker: { state: "CLOSED" } })).toBe("offline");
  });
  it("keeps authentication classification entirely separate from cloud status", () => {
    expect(isCommandAuthError({ data: { code: "UNAUTHORIZED" } })).toBe(true);
    expect(isCommandAuthError({ code: "FORBIDDEN" })).toBe(true);
    expect(isCommandAuthError({ mcCloudReachable: true })).toBe(false);
  });
  it("recognizes exact local device-session errors through real tRPC cause wrapping, not arbitrary prose", () => {
    const cause = new Error("MC_DEVICE_SESSION_REQUIRED");
    expect(isCommandAuthError(cause)).toBe(true);
    expect(isCommandAuthError(new Error("MC_DEVICE_SESSION_REQUIRED", { cause }))).toBe(true);
    expect(isCommandAuthError({ cause: { cause } })).toBe(true);
    expect(isCommandAuthError(new Error("network error mentioning MC_DEVICE_SESSION_REQUIRED incident"))).toBe(false);
    expect(isCommandAuthError(new Error("MC_CLOUD_UNAVAILABLE"))).toBe(false);
    const cyclic: Record<string, unknown> = {}; cyclic.cause = cyclic;
    expect(isCommandAuthError(cyclic)).toBe(false);
  });
  it("parses only renderable morning and daily data, not objects masquerading as text", () => {
    expect(parseCommandMorningBrief({ brief: "Fixture brief" })).toEqual({ brief: "Fixture brief", date: undefined, generatedAt: undefined });
    expect(parseCommandMorningBrief({ brief: {} })).toBeNull();
    expect(parseCommandDailyBrief(daily)).toEqual({ ...daily, quote: { text: daily.quote.text, author: undefined } });
    expect(parseCommandDailyBrief({ ...daily, weather: null, quote: null, worldNews: [], techNews: [] })?.worldNews).toEqual([]);
    for (const data of [{ ...daily, worldNews: {} }, { ...daily, techNews: [null] }, { ...daily, quote: { text: {} } }, { ...daily, weather: { ...weather, humidity: 101 } }, { ...daily, weather: { ...weather, temperature: NaN } }]) {
      expect(parseCommandDailyBrief(data)).toBeNull();
    }
  });
  it.each(["nl", "de", "en"])("provides distinct localized failure/unknown/cloud/example messages in %s", language => {
    const copy = commandHomeCopy(language);
    expect(copy.unknown).not.toBe(copy.confirmed);
    expect(copy.auth).not.toBe(copy.unavailable);
    expect(copy.cloudNote).toMatch(/MC/);
    expect(copy.examples.length).toBeGreaterThan(15);
  });
});

// Audit regressions: actual Dashboard handlers, no product layer substituted.
describe("audit: approval restart and stale-owner callbacks", () => {
  it("does not send the same unknown-ACK approval again after a fresh Dashboard mount", async () => {
    success(fixture.approvals, [approval]);
    fixture.mutate.mockRejectedValue(new Error("synthetic lost acknowledgement"));
    renderToStaticMarkup(<DashboardScreen />);
    activateScreenEffects();
    await fixture.buttons.find(button => button.accessibilityLabel?.startsWith(`${nl.dashboard.approve}:`)).onPress();
    fixture.cleanup.reverse().forEach(cleanup => cleanup()); fixture.cleanup = [];
    fixture.effects = []; fixture.buttons = [];
    renderToStaticMarkup(<DashboardScreen />);
    activateScreenEffects();
    const secondButton = fixture.buttons.find(button => button.accessibilityLabel?.startsWith(`${nl.dashboard.approve}:`));
    if (secondButton) await secondButton.onPress();
    expect(fixture.mutate).toHaveBeenCalledTimes(1);
  });
});

describe("audit: durable preflight and owner fences", () => {
  it("sends no approval mutation when the durable claim cannot be written", async () => {
    success(fixture.approvals, [approval]); fixture.storageFailure = true;
    renderToStaticMarkup(<DashboardScreen />); activateScreenEffects();
    await fixture.buttons.find(button => button.accessibilityLabel?.startsWith(`${nl.dashboard.approve}:`)).onPress();
    expect(fixture.mutate).not.toHaveBeenCalled(); expect(fixture.invalidate).not.toHaveBeenCalled();
  });
  it.each(["owner", "auth", "ABA"])("ignores the held A approval acknowledgement after %s lifecycle change", async kind => {
    success(fixture.approvals, [approval]);
    let resolve!: (value: unknown) => void;
    fixture.mutate.mockImplementation(() => new Promise(done => { resolve = done; }));
    renderToStaticMarkup(<DashboardScreen />); activateScreenEffects();
    const pending = fixture.buttons.find(button => button.accessibilityLabel?.startsWith(`${nl.dashboard.approve}:`)).onPress();
    for (let index = 0; index < 40; index++) await Promise.resolve();
    expect(fixture.mutate).toHaveBeenCalledTimes(1);
    if (kind === "auth") fixture.authGeneration += 1;
    else { fixture.owner = kind === "ABA" ? "synthetic-owner-A" : "synthetic-owner-B"; fixture.epoch += kind === "ABA" ? 2 : 1; }
    resolve({ success: true, approvalId: approval.id, action: "approve" }); await pending;
    expect(fixture.invalidate).not.toHaveBeenCalled();
    const stored = [...fixture.storage.values()].map(value => JSON.parse(value));
    expect(stored.flatMap(record => record.attempts ?? []).every(attempt => attempt.state !== "confirmed")).toBe(true);
  });
  it("does not dispatch a rendered A card after the MC owner changed before the tap", async () => {
    success(fixture.approvals, [approval]); renderToStaticMarkup(<DashboardScreen />); activateScreenEffects();
    fixture.owner = "synthetic-owner-B"; fixture.epoch += 1;
    await fixture.buttons.find(button => button.accessibilityLabel?.startsWith(`${nl.dashboard.approve}:`)).onPress();
    expect(fixture.mutate).not.toHaveBeenCalled();
  });
});

describe("actual reduced-motion preference", () => {
  it("does not start the Command pulse under reduced motion", () => {
    vi.stubGlobal("window", { matchMedia: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
    renderToStaticMarkup(<DashboardScreen />); activateScreenEffects();
    expect(fixture.animationStart).not.toHaveBeenCalled();
  });
  it("does not start any real TypingDots loop under reduced motion", async () => {
    vi.stubGlobal("window", { matchMedia: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) });
    const { TypingDots } = await import("../components/typing-dots");
    renderToStaticMarkup(<TypingDots />); activateScreenEffects();
    expect(fixture.animationStart).not.toHaveBeenCalled();
  });
});
