import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
// Only native host primitives are replaced. The real status component and domain
// translations/render branches are exercised; no engine, DB, token or device call.
vi.mock("react-native", () => ({
  View: ({ children }: any) => React.createElement("div", null, children),
  Text: ({ children }: any) => React.createElement("span", null, children),
  Pressable: ({ children, accessibilityLabel }: any) => React.createElement("button", { "aria-label": accessibilityLabel }, children),
}));
import { CommandTaskStatus } from "../components/command-task-status";

describe("rendered CommandTaskStatus", () => {
  it("labels accepted work as processing, never as completed", () => {
    const html = renderToStaticMarkup(<CommandTaskStatus record={{ state: "processing" }} />);
    expect(html).toContain("Ontvangen door MC");
    expect(html).toContain("Nog niet voltooid");
    expect(html).not.toContain("Voltooid.");
    expect(html).not.toContain("<button");
  });
  it.each(["nl", "de", "en"])("renders explicit timeout/cancel distinction and reconnect in %s", language => {
    const html = renderToStaticMarkup(<CommandTaskStatus record={{ state: "blocked", failure: "timeout" }} language={language} onReconnect={() => {}} />);
    expect(html).toContain("<button");
    expect(html).toMatch(/annuleert|abgebrochen|cancel/);
    expect(html).not.toMatch(/onClick|server.*stopped/);
  });
  it("does not present terminal provider quota failure with a restart button", () => {
    const html = renderToStaticMarkup(<CommandTaskStatus record={{ state: "failed", failure: "quota" }} onReconnect={() => {}} />);
    expect(html).toContain("412/429");
    expect(html).toContain("niet opnieuw gestart");
    expect(html).not.toContain("<button");
  });
  it("shows owner auth denial rather than generic success", () => {
    const html = renderToStaticMarkup(<CommandTaskStatus record={{ state: "blocked", failure: "auth" }} />);
    expect(html).toContain("eigenaarsessie");
    expect(html).not.toContain("Voltooid.");
  });
  it("renders completion only for a terminal completed state", () => {
    const html = renderToStaticMarkup(<CommandTaskStatus record={{ state: "completed" }} />);
    expect(html).toContain("Voltooid.");
    expect(html).not.toContain("Nog niet");
    expect(html).not.toContain("<button");
  });
  it("does not offer unsafe resubmission for a missing ordinary-chat receipt", () => {
    const html = renderToStaticMarkup(<CommandTaskStatus record={{ state: "blocked", failure: "receipt_unknown" }} onReconnect={() => {}} />);
    expect(html).toContain("niet opnieuw verstuurd");
    expect(html).not.toContain("<button");
  });
});
