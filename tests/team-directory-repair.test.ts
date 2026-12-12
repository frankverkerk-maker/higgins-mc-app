import { describe, expect, it, vi } from "vitest";
import { TeamDirectoryService, teamDirectoryHandler, teamDirectory } from "../server/team-directory";
import { canonicalizeFeedAgents, mapTeamFeedAgents, whitelabVisible } from "../lib/team-feed-mapper";
import { getTeam } from "../constants/team";

const now = 1_800_000_000_000;
const record = { name: "Analyst", role: "Analyst", department: "Executive Office", department_id: "executive", status: "active", current_task: "Private task" };
const response = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
const serviceFor = (body: unknown, clock = () => now) => new TeamDirectoryService(vi.fn(async () => response(body)) as typeof fetch, clock);

describe("directory repair security and freshness regressions", () => {
  it("preserves stale origin and age, also on repeated successful upstream reads", async () => {
    let time = now;
    const origin = new Date(now - 120_000).toISOString();
    const service = serviceFor({ edition: "internal", source: "stale", fetchedAt: origin, agents: [record] }, () => time);
    expect(await service.get()).toMatchObject({ source: "stale", fetchedAt: origin });
    time += 601_000;
    await expect(service.get()).rejects.toThrow();
  });

  it.each([undefined, "not-a-date", new Date(now + 1).toISOString(), new Date(now - 600_000).toISOString()])("rejects stale with invalid/future/expired origin %s", async fetchedAt => {
    await expect(serviceFor({ edition: "internal", source: "stale", fetchedAt, agents: [record] }).get()).rejects.toThrow();
  });

  it("keeps an older live origin and degrades it instead of inventing a new clock", async () => {
    const fetchedAt = new Date(now - 31_000).toISOString();
    expect(await serviceFor({ edition: "internal", source: "live", fetchedAt, agents: [] }).get())
      .toMatchObject({ source: "stale", fetchedAt, agents: [], count: 0 });
  });

  it("stable classified id beats a public label and flag", () => {
    const malicious = { ...record, department_id: "mtd", is_classified: 0 };
    expect(whitelabVisible(malicious)).toBe(false);
    expect(canonicalizeFeedAgents([malicious])[0]).toMatchObject({ department: "Morgan Trading Desk", isClassified: true });
  });

  it("conflicting flags cannot downgrade classification", () => {
    expect(whitelabVisible({ ...record, isClassified: true, is_classified: 0 })).toBe(false);
    expect(whitelabVisible({ ...record, department_id: "unknown-id" })).toBe(false);
    expect(whitelabVisible({ ...record, departmentId: "mtd" })).toBe(false);
  });

  it("deduplicates canonical identity across id/label representations", () => {
    expect(() => canonicalizeFeedAgents([record, { ...record, department_id: undefined }])).toThrow(/ambiguous_agent_identity/);
  });

  it("merges metadata by department+name and uses validated feed metadata", () => {
    const agents = mapTeamFeedAgents([
      { ...record, name: "Higgins", model: "Current model", provider: "Current provider", reportsTo: "Current lead", specialties: ["current"] },
      { ...record, name: "Higgins", department_id: "jlc" },
    ], getTeam("internal"));
    expect(agents[0]).toMatchObject({ model: "Current model", provider: "Current provider", reportsTo: "Current lead", specialties: ["current"] });
    expect(agents[1].model).toBeUndefined();
    expect(agents[1].isOrchestrator).toBeUndefined();
  });

  it("public handler never treats app bearer/local edition as internal authority", async () => {
    const get = vi.spyOn(teamDirectory, "get").mockResolvedValue({
      edition: "internal", source: "live", fetchedAt: new Date(now).toISOString(), count: 2, contractVersion: 2,
      agents: [record, { ...record, name: "Classified", department_id: "mtd", is_classified: 0 }],
    });
    let body: any;
    const res = { set: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn(value => { body = value; }) };
    try {
      await teamDirectoryHandler({ headers: { authorization: "Bearer synthetic-app-only" }, query: { edition: "internal" } } as any, res as any);
      expect(res.set).toHaveBeenCalledWith("Cache-Control", "no-store");
      expect(body.edition).toBe("whitelab");
      expect(body.agents.map((agent: any) => agent.name)).toEqual(["Analyst"]);
      expect(body.agents[0]).not.toHaveProperty("currentTask");
      expect(body.agents[0]).not.toHaveProperty("current_task");
      expect(body.count).toBe(1);
    } finally { get.mockRestore(); }
  });
});

describe("directory response and handler boundaries", () => {
  it("rejects malformed JSON, advertised oversize and streamed byte oversize", async () => {
    const fixtures = [
      new Response("{bad", { headers: { "Content-Type": "application/json" } }),
      new Response("{}", { headers: { "Content-Type": "application/json", "Content-Length": "1000001" } }),
      // A multibyte body must be measured in bytes, not string.length.
      new Response(JSON.stringify({ edition: "internal", agents: [], extra: "é".repeat(500_001) }), { headers: { "Content-Type": "application/json" } }),
    ];
    for (const fixture of fixtures) {
      const service = new TeamDirectoryService(vi.fn(async () => fixture) as typeof fetch, () => now);
      await expect(service.get()).rejects.toThrow();
    }
  });

  it("uses exact original-age boundaries and respects retry backoff", async () => {
    let clock = now;
    const fetcher = vi.fn().mockResolvedValueOnce(response({ edition: "internal", agents: [] })).mockRejectedValue(new Error("fixture offline"));
    const service = new TeamDirectoryService(fetcher as typeof fetch, () => clock);
    expect((await service.get()).source).toBe("live");
    clock += 29_999; expect((await service.get()).source).toBe("live"); expect(fetcher).toHaveBeenCalledTimes(1);
    clock += 1; expect((await service.get()).source).toBe("stale");
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    await service.get(); expect(fetcher).toHaveBeenCalledTimes(2);
    clock = now + 600_000; await expect(service.get()).rejects.toThrow();
  });

  it("handler returns no-store 503 with no upstream details", async () => {
    const get = vi.spyOn(teamDirectory, "get").mockRejectedValue(new Error("synthetic-private-upstream-message"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = { set: vi.fn(), status: vi.fn().mockReturnThis(), json: vi.fn() };
    try {
      await teamDirectoryHandler({ headers: {} } as any, res as any);
      expect(res.status).toHaveBeenCalledWith(503);
      expect(res.json).toHaveBeenCalledWith({ error: "team_directory_unavailable" });
      expect(res.set).toHaveBeenCalledWith("Cache-Control", "no-store");
      expect(log.mock.calls.flat().join(" ")).not.toContain("synthetic-private");
    } finally { get.mockRestore(); log.mockRestore(); }
  });
});
