import React, { act } from "react";
import { DOMImplementation } from "@xmldom/xmldom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({
  getItem: vi.fn(), setItem: vi.fn(), appState: undefined as undefined | ((status: string) => void), remove: vi.fn(),
}));
vi.mock("@react-native-async-storage/async-storage", () => ({ default: { getItem: boundary.getItem, setItem: boundary.setItem } }));
vi.mock("react-native", () => ({ Platform: { OS: "web" }, AppState: { addEventListener: (_: string, handler: (status: string) => void) => { boundary.appState = handler; return { remove: boundary.remove }; } } }));
vi.mock("../constants/oauth", () => ({ getApiBaseUrl: () => "https://directory.invalid" }));
import { useTeamFeed, type TeamFeedResult } from "../lib/team-feed";
import { EditionProvider, useEdition } from "../lib/edition-provider";
import { projectTower } from "../lib/tower-directory";
import { TeamDirectoryService } from "../server/team-directory";
import type { Edition } from "../constants/team";

let root: any;
let host: any;
let result: TeamFeedResult;
let editionResult: ReturnType<typeof useEdition>;
let fetcher: ReturnType<typeof vi.fn>;
const now = 1_800_000_000_000;
const internal = [{ name: "Public", role: "Reader", department: "Executive Office", department_id: "executive" },
  { name: "Private", role: "Reader", department: "Executive Office", department_id: "mtd", is_classified: 0, current_task: "Private task" }];
const json = (body: any) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
const payload = (extra: any = {}) => ({ edition: "internal", agents: internal, ...extra });
const deferred = <T,>() => { let resolve!: (value: T) => void; let reject!: (error: Error) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const flush = async () => { await act(async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); }); };

function Probe({ edition = "internal", ready = true, context = "fixture-a" }: { edition?: Edition; ready?: boolean; context?: string }) {
  result = useTeamFeed(edition, { ready, contextKey: context });
  return <span>{result.edition}:{result.team.map(agent => agent.name).join(",")}</span>;
}
function EditionProbe() { editionResult = useEdition(); return <span>{editionResult.edition}:{String(editionResult.ready)}</span>; }

beforeEach(async () => {
  vi.useFakeTimers(); vi.setSystemTime(now);
  boundary.getItem.mockReset().mockResolvedValue("https://directory.invalid/api/app/team-feed");
  boundary.setItem.mockReset().mockResolvedValue(undefined); boundary.remove.mockReset();
  const doc: any = new DOMImplementation().createDocument("http://www.w3.org/1999/xhtml", "html", null);
  const element = doc.createElement("div"); doc.documentElement.appendChild(element);
  const noop = () => {};
  doc.addEventListener = doc.removeEventListener = noop;
  const prototype = Object.getPrototypeOf(element);
  prototype.addEventListener = prototype.removeEventListener = noop;
  prototype.style = {};
  const win = { document: doc, location: { hostname: "directory.invalid", origin: "https://directory.invalid", protocol: "https:" }, HTMLIFrameElement: class {}, HTMLElement: class {}, addEventListener: noop, removeEventListener: noop };
  doc.defaultView = win;
  vi.stubGlobal("window", win); vi.stubGlobal("document", doc); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const clientModule = "react-dom/client";
  const { createRoot } = await import(clientModule);
  root = createRoot(element); host = element;
  fetcher = vi.fn(async () => json(payload())); vi.stubGlobal("fetch", fetcher);
});
afterEach(async () => {
  await act(async () => { root?.unmount(); });
  vi.useRealTimers(); vi.unstubAllGlobals();
});
const mount = async (props: Parameters<typeof Probe>[0] = {}) => { await act(async () => { root.render(<Probe {...props} />); }); await flush(); };

describe("real team-feed hook lifecycle with isolated boundaries", () => {
  it("mounts one request, keeps real empty feed empty and deduplicates refresh", async () => {
    fetcher.mockResolvedValueOnce(json(payload({ agents: [] })));
    await mount();
    expect(result.team).toEqual([]); expect(result.source).toBe("live"); expect(result.loading).toBe(false);
    const next = deferred<Response>(); fetcher.mockReturnValue(next.promise);
    await act(async () => { result.refresh(); result.refresh(); result.refresh(); });
    expect(fetcher).toHaveBeenCalledTimes(2); expect(result.loading).toBe(true);
    next.resolve(json(payload({ agents: [] }))); await flush();
    expect(result.loading).toBe(false); expect(result.team).toEqual([]);
    expect(fetcher.mock.calls[0][1]).toMatchObject({ credentials: "omit", redirect: "error", headers: { Accept: "application/json" } });
  });

  it("narrows during render, aborts old request and ignores its late response", async () => {
    await mount(); expect(result.team.some(agent => agent.name === "Private")).toBe(true);
    const old = deferred<Response>(); fetcher.mockReturnValueOnce(old.promise);
    await act(async () => { result.refresh(); });
    const signal = fetcher.mock.calls[1][1].signal;
    fetcher.mockRejectedValue(new Error("fixture unavailable"));
    await mount({ edition: "whitelab" });
    expect(signal.aborted).toBe(true);
    expect(result.team.some(agent => agent.name === "Private")).toBe(false);
    expect(result.departments.some(department => department.id === "mtd")).toBe(false);
    old.resolve(json(payload())); await flush();
    expect(result.edition).toBe("whitelab"); expect(host.textContent).not.toContain("Private");
  });

  it("remote whitelab remains restrictive through refresh failure and expiry", async () => {
    fetcher.mockResolvedValueOnce(json(payload({ edition: "whitelab" })));
    await mount(); expect(fetcher).toHaveBeenCalledTimes(1); expect(result.edition).toBe("whitelab");
    fetcher.mockRejectedValue(new Error("fixture unavailable"));
    await act(async () => { await vi.advanceTimersByTimeAsync(600_000); });
    expect(result.edition).toBe("whitelab"); expect(result.source).toBe("builtin");
    expect(result.team.some(agent => agent.isClassified)).toBe(false);
    expect(projectTower(result.team, result.departments, result.edition, false).floors).toHaveLength(8);
  });

  it.each([undefined, "invalid", new Date(now + 1).toISOString(), new Date(now - 600_000).toISOString()])("rejects stale origin %s without live activity", async fetchedAt => {
    fetcher.mockResolvedValueOnce(json(payload({ source: "stale", fetchedAt })));
    await mount({ edition: "whitelab" });
    expect(result.source).toBe("builtin"); expect(result.error).toBe("unavailable");
    expect(result.team.some(agent => agent.currentTask)).toBe(false);
  });

  it("expires at exact original TTL, suppresses status at 30s and rechecks on resume", async () => {
    fetcher.mockResolvedValueOnce(json(payload({ fetchedAt: new Date(now).toISOString() })));
    await mount();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(result.source).toBe("stale");
    vi.setSystemTime(now + 600_000); fetcher.mockRejectedValue(new Error("offline"));
    await act(async () => { boundary.appState?.("active"); }); await flush();
    expect(result.source).toBe("builtin");
  });

  it("settles timeout loading even for a fetcher ignoring abort; aborts cleanup and stops polling", async () => {
    const pending = deferred<Response>(); fetcher.mockReturnValue(pending.promise);
    await mount(); const signal = fetcher.mock.calls[0][1].signal;
    await act(async () => { await vi.advanceTimersByTimeAsync(35_000); });
    expect(signal.aborted).toBe(true); expect(result.loading).toBe(false); expect(result.error).toBe("timeout");
    await act(async () => { result.refresh(); }); const second = fetcher.mock.calls[1][1].signal;
    await act(async () => { root.unmount(); }); root = undefined;
    expect(second.aborted).toBe(true); expect(boundary.remove).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(120_000); expect(fetcher).toHaveBeenCalledTimes(2);
    pending.resolve(json(payload())); await flush();
  });

  it("never exposes the old context on a context change", async () => {
    await mount(); const pending = deferred<Response>(); fetcher.mockReturnValue(pending.promise);
    await mount({ context: "fixture-b", edition: "whitelab" });
    expect(result.source).toBe("builtin"); expect(result.edition).toBe("whitelab");
    expect(host.textContent).not.toContain("Private");
    pending.resolve(json(payload({ edition: "whitelab", agents: [] }))); await flush(); expect(result.team).toEqual([]);
  });

  it("unknown stable id cannot become public after internal data is narrowed", async () => {
    fetcher.mockResolvedValueOnce(json(payload({ agents: [{ ...internal[0], name: "UnknownRestricted", department_id: "unrecognized" }] })));
    await mount(); expect(result.team[0].name).toBe("UnknownRestricted");
    const pending = deferred<Response>(); fetcher.mockReturnValue(pending.promise);
    await mount({ edition: "whitelab" });
    expect(result.team.some(agent => agent.name === "UnknownRestricted")).toBe(false);
    pending.resolve(json(payload({ edition: "whitelab", agents: [] }))); await flush();
  });

  it("real service-to-hook-to-Tower pipeline never promotes stale source or activity", async () => {
    const origin = new Date(now - 120_000).toISOString();
    const service = new TeamDirectoryService(vi.fn(async () => json(payload({ source: "stale", fetchedAt: origin }))) as typeof fetch, () => now);
    fetcher.mockImplementation(async () => json(await service.get()));
    await mount(); expect(result.source).toBe("stale");
    const tower = projectTower(result.team, result.departments, result.edition, result.source === "live");
    expect(tower.floors).toHaveLength(11);
    expect(tower.floors.every(floor => floor.activeCount === 0)).toBe(true);
    expect(tower.floors.flatMap(floor => floor.departments.flatMap(group => group.agents)).some(agent => agent.currentTask)).toBe(false);
  });

  it("does not fetch before edition readiness", async () => {
    await mount({ ready: false }); expect(fetcher).not.toHaveBeenCalled();
    expect(result.edition).toBe("whitelab"); expect(result.team.some(agent => agent.isClassified)).toBe(false);
  });

  it("filters unknown ids and classified canonical records before final projection", async () => {
    fetcher.mockResolvedValueOnce(json(payload({ agents: [...internal, { ...internal[0], name: "Unknown", department_id: "unknown" }, { ...internal[0], name: "Conflict", departmentId: "mtd" }] })));
    await mount({ edition: "whitelab" });
    expect(result.team.map(agent => agent.name)).toEqual(["Public"]);
    expect(result.departments).toHaveLength(8);
  });
});

describe("real edition provider", () => {
  it("starts public before delayed hydration and settles safely on rejection", async () => {
    const read = deferred<string>(); boundary.getItem.mockReturnValue(read.promise);
    await act(async () => { root.render(<EditionProvider><EditionProbe /></EditionProvider>); });
    expect(editionResult.edition).toBe("whitelab"); expect(editionResult.ready).toBe(false);
    read.reject(new Error("storage unavailable")); await flush();
    expect(editionResult.edition).toBe("whitelab"); expect(editionResult.ready).toBe(true);
  });
  it("late hydration cannot override a new preference; writes are ordered and fail safely", async () => {
    const read = deferred<string>(); boundary.getItem.mockReturnValue(read.promise);
    await act(async () => { root.render(<EditionProvider><EditionProbe /></EditionProvider>); });
    boundary.setItem.mockRejectedValue(new Error("storage unavailable"));
    await act(async () => { await editionResult.setEdition("whitelab"); });
    read.resolve("internal"); await flush();
    expect(editionResult.edition).toBe("whitelab"); expect(editionResult.ready).toBe(true);
    expect(boundary.setItem).toHaveBeenCalledWith("higgins_edition", "whitelab");
  });
});
