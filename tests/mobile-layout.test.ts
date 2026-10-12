import { describe, expect, it } from "vitest";
import { MIN_TOUCH_SIZE, mobileLayout } from "../lib/mobile-layout";
import { getTranslations } from "../lib/i18n";

describe("compacte mobiele interface", () => {
  it.each([320, 375, 390, 430])("keeps text stacked and actions reachable at %i pixels", width => {
    expect(mobileLayout(width)).toMatchObject({
      compact: true, stackedAgentDetails: true, quickCommandColumns: 2,
      horizontalPadding: 12, tabLabelLetterSpacing: 0, touchSize: 44,
    });
    expect(width / 6).toBeGreaterThanOrEqual(MIN_TOUCH_SIZE);
  });

  it("keeps tablet and desktop layout intact", () => {
    expect(mobileLayout(768)).toMatchObject({ compact: false, stackedAgentDetails: false, quickCommandColumns: 3 });
    expect(mobileLayout(1280).horizontalPadding).toBe(20);
  });

  it("accommodates larger system text without freezing a phone-specific width", () => {
    expect(mobileLayout(768, 1.5)).toMatchObject({ narrow: true, stackedAgentDetails: true });
    expect(mobileLayout(320).tabFontSize).toBe(9);
    expect(mobileLayout(390).tabFontSize).toBe(10);
  });

  it.each(["nl", "de", "en"] as const)("provides compact labels and an explicit Higgins action in %s", language => {
    const t = getTranslations(language);
    expect(t.tower.askHiggins).toContain("Higgins");
    expect(t.tabs.teamCompact).toBeTruthy();
    expect(t.tabs.docsCompact.length).toBeLessThanOrEqual(5);
    expect(t.tabs.settingsCompact.length).toBeLessThanOrEqual(7);
    // Full screen titles remain available to assistive technology.
    expect(t.tabs.settings).not.toBe(t.tabs.settingsCompact);
  });
});
