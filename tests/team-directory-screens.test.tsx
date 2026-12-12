import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ feed: {} as any, edition: "internal", ready: true, language: "nl", translations: {} as any,
  buttons: [] as any[], floorButtons: [] as any[], push: vi.fn(), haptic: vi.fn(), expanded: undefined as string | undefined }));
vi.mock("react", async importOriginal => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, useState: (initial: any) => {
    return actual.useState(initial === null && state.expanded !== undefined ? state.expanded : initial);
  } };
});
vi.mock("react-native", () => {
  const View = ({ children }: any) => <div>{children}</div>;
  const Text = ({ children }: any) => <span>{children}</span>;
  return { View, ScrollView: View, Text,
    Pressable: (props: any) => { state.buttons.push(props); return <button aria-label={props.accessibilityLabel} aria-expanded={props.accessibilityState?.expanded} disabled={props.disabled}>{props.children}</button>; },
    StyleSheet: { create: (value: any) => value }, Platform: { OS: "ios" },
    ActivityIndicator: () => <span>loading</span>, useWindowDimensions: () => ({ width: 375, fontScale: 1.5 }),
  };
});
vi.mock("react-native-reanimated", () => {
  const View = ({ children }: any) => <div>{children}</div>;
  const chain: any = { duration: () => chain, easing: () => chain };
  return { default: { View, Text: View }, Easing: { out: (value: any) => value, cubic: 0 },
    FadeInDown: chain, FadeOutUp: chain, LinearTransition: chain,
    interpolateColor: () => "#000", useAnimatedStyle: () => ({}), useReducedMotion: () => true,
    useSharedValue: (value: any) => ({ value }), withTiming: (value: any) => value };
});
vi.mock("expo-haptics", () => ({ impactAsync: state.haptic, ImpactFeedbackStyle: { Light: "light", Medium: "medium" } }));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: state.push }) }));
vi.mock("../components/screen-container", () => ({ ScreenContainer: ({ children }: any) => <main>{children}</main> }));
vi.mock("../components/app-background", () => ({ AppBackground: ({ children }: any) => <div>{children}</div> }));
vi.mock("../components/higgins-avatar", () => ({ HigginsAvatar: () => <span>avatar</span> }));
vi.mock("../components/language-switcher", () => ({ LanguageSwitcher: () => <span>language</span> }));
vi.mock("../lib/language-provider", () => ({ useLanguage: () => ({ t: state.translations, language: state.language }) }));
vi.mock("../lib/edition-provider", () => ({ useEdition: () => ({ edition: state.edition, ready: state.ready }) }));
// Feed is exercised separately in the real-hook lifecycle suite. Here only that
// external request lifecycle is replaced; real screen, mapper, projection/card.
vi.mock("../lib/team-feed", async importOriginal => {
  const actual = await importOriginal<typeof import("../lib/team-feed")>();
  return { ...actual, useTeamFeed: () => state.feed };
});
vi.mock("@react-native-async-storage/async-storage", () => ({ default: {} }));
vi.mock("../constants/oauth", () => ({ getApiBaseUrl: () => "https://directory.invalid" }));
import TeamPulseScreen from "../app/(tabs)/agents";
import TowerScreen from "../app/(tabs)/tower";
import { TowerFloorCard } from "../components/tower-floor-card";
import { getDepartments } from "../constants/team";
import { getTranslations } from "../lib/i18n";
import { projectTower } from "../lib/tower-directory";

beforeEach(() => {
  state.language = "nl"; state.translations = getTranslations("nl"); state.edition = "internal";
  state.buttons = []; state.floorButtons = []; state.expanded = undefined; state.push.mockReset(); state.haptic.mockReset().mockRejectedValue(new Error("device not available"));
  state.feed = { team: [], departments: getDepartments("whitelab"), edition: "whitelab", source: "live", loading: false, error: null, refresh: vi.fn() };
});

describe("directory screens using real render logic", () => {
  it.each(["nl", "de", "en"] as const)("empty roster in %s invents neither core agents nor Content Pipeline", language => {
    state.language = language; state.translations = getTranslations(language);
    const html = renderToStaticMarkup(<TeamPulseScreen />);
    expect(html).not.toContain("Content Pipeline"); expect(html).not.toContain("7-agent");
    expect(html).not.toContain("Higgins"); expect(html).not.toContain("Nathalie"); expect(html).not.toContain("Warren");
    expect(html).not.toContain(state.translations.agents.activeAgents);
    expect(state.buttons).toHaveLength(1);
  });

  it("agent rows have qualified identity, expansion semantics and best-effort haptics", async () => {
    state.feed.team = [{ name: "Elena", role: "Reader", department: "Executive Office", status: "offline" }, { name: "Elena", role: "Legal", department: "Justitia Legal Council", status: "busy" }];
    renderToStaticMarkup(<TeamPulseScreen />);
    const rows = state.buttons.filter(button => button.accessibilityLabel.startsWith("Details:"));
    expect(rows).toHaveLength(2);
    expect(rows[0].accessibilityRole).toBe("button"); expect(rows[0].accessibilityState).toEqual({ expanded: false });
    expect(rows[0].accessibilityLabel).not.toBe(rows[1].accessibilityLabel);
    expect(() => rows[0].onPress()).not.toThrow(); await Promise.resolve();
    expect(state.haptic).toHaveBeenCalledTimes(1);
  });

  it.each(["active", "busy", "offline", "idle", "standby"])("core and department details agree for %s without a task", status => {
    state.feed.team = [{ name: "Higgins", role: "COO", department: "Executive Office", status }];
    state.expanded = "Executive Office\0Higgins";
    const html = renderToStaticMarkup(<TeamPulseScreen />);
    const expected = status === "active" ? state.translations.agents.statusActive : status === "busy" ? state.translations.agents.statusBusy : status === "offline" ? state.translations.agents.statusOffline : state.translations.agents.statusStandby;
    expect(html.split(expected).length - 1).toBe(3);
    expect(state.buttons.filter(button => button.accessibilityState?.expanded)).toHaveLength(2);
  });

  it("identical names in separate departments do not expand together or share activity", () => {
    state.feed.team = [{ name: "Elena", role: "Reader", department: "Executive Office", status: "offline", currentTask: "Executive task" }, { name: "Elena", role: "Legal", department: "Justitia Legal Council", status: "busy", currentTask: "Legal task" }];
    state.expanded = "Justitia Legal Council\0Elena";
    const html = renderToStaticMarkup(<TeamPulseScreen />);
    expect(html).toContain("Legal task"); expect(html).not.toContain("Executive task");
    expect(state.buttons.filter(button => button.accessibilityState?.expanded)).toHaveLength(1);
  });

  it.each(["nl", "de", "en"] as const)("Tower projects the restrictive feed edition and honest source in %s", language => {
    state.language = language; state.translations = getTranslations(language);
    const html = renderToStaticMarkup(<TowerScreen />);
    expect(state.buttons).toHaveLength(9); // one refresh plus eight real floor-card headers
    expect(html).not.toContain("B1"); expect(html).not.toContain("Morgan Trading Desk");
    expect(html).not.toContain("11"); expect(html).not.toContain(state.translations.tower.legendClassified);
  });

  it("refresh is disabled and busy with safe auth feedback", () => {
    state.feed.loading = true; state.feed.error = "auth";
    const html = renderToStaticMarkup(<TowerScreen />);
    expect(state.buttons[0].disabled).toBe(true); expect(state.buttons[0].accessibilityState.busy).toBe(true);
    expect(html).toContain("MC-toegang ontbreekt");
  });

  it("existing Tower header and Higgins transfer callbacks retain concrete department targets", async () => {
    state.feed.edition = "internal";
    state.feed.departments = getDepartments("internal");
    state.feed.team = [{ name: "New", role: "Reader", department: "Research One" }, { name: "New2", role: "Reader", department: "Research Two", isClassified: true }];
    renderToStaticMarkup(<TowerScreen />);
    const other = state.buttons.find(button => button.accessibilityLabel?.startsWith("0 "));
    expect(other).toBeDefined(); other.onPress(); other.onLongPress(); await Promise.resolve();
    expect(state.haptic).toHaveBeenCalledTimes(2);
    expect(state.push).toHaveBeenCalledTimes(1);
    expect(state.push.mock.calls[0][0].params.prefill).toContain("Research One · Research Two");
  });

  it("expanded real floor-card keeps agent text outside toggle and sends only a concept callback", () => {
    const team = [{ name: "Nathalie", role: "Office Manager", department: "Executive Office", currentTask: "Sensitive task" }];
    const floor = projectTower(team, getDepartments("internal"), "internal", false).floors[0];
    const toggle = vi.fn(); const transfer = vi.fn();
    const html = renderToStaticMarkup(<TowerFloorCard floor={floor} expanded live={false} agentLabel="agents" longPressHint="hint" actionLabel="Ask Higgins" onToggle={toggle} onLongPress={transfer} />);
    expect(html).toContain("Nathalie"); expect(html).not.toContain("Sensitive task");
    expect(state.buttons).toHaveLength(2); expect(state.buttons[0].accessibilityState.expanded).toBe(true);
    state.buttons[1].onPress(); expect(transfer).toHaveBeenCalledWith("Executive Office"); expect(toggle).not.toHaveBeenCalled();
    state.buttons[0].onPress(); expect(toggle).toHaveBeenCalledWith(8);
  });
});
