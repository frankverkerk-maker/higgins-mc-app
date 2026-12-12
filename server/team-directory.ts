import type { Request, Response } from "express";
import {
  canonicalizeFeedAgents,
  teamFeedSchema,
  teamFeedFreshness,
  whitelabVisible,
  type TeamFeed,
} from "../lib/team-feed-mapper";

/** Command Center's one authoritative directory source (not its own DB). */
export const MC_TEAM_FEED_URL =
  "https://higgins-dash-bbdpujw2.manus.space/api/app/team-feed";

const FRESH_MS = 30_000;
const STALE_MS = 10 * 60_000;
const UPSTREAM_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 1_000_000;

type DirectoryResult = TeamFeed & {
  count: number;
  source: "live" | "stale";
  fetchedAt: string;
  contractVersion: 2;
};

export class TeamDirectoryService {
  private cached: DirectoryResult | null = null;
  private pending: Promise<DirectoryResult> | null = null;
  private retryAfter = 0;

  constructor(
    private readonly fetcher: typeof fetch = fetch,
    private readonly clock: () => number = Date.now,
    private readonly url = MC_TEAM_FEED_URL,
  ) {}

  private async refresh(): Promise<DirectoryResult> {
    if (this.pending) return this.pending;
    this.pending = (async () => {
      const response = await this.fetcher(this.url, {
        headers: { Accept: "application/json" },
        redirect: "error",
        credentials: "omit",
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`upstream_http_${response.status}`);
      if (!(response.headers.get("content-type") ?? "").includes("application/json")) {
        throw new Error("upstream_content_type");
      }
      const length = Number(response.headers.get("content-length") ?? 0);
      if (length > MAX_RESPONSE_BYTES) throw new Error("upstream_too_large");
      const reader = response.body?.getReader();
      if (!reader) throw new Error("upstream_empty_body");
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > MAX_RESPONSE_BYTES) throw new Error("upstream_too_large");
          chunks.push(part.value);
        }
      } finally {
        if (bytes > MAX_RESPONSE_BYTES) await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      const body = new Uint8Array(bytes);
      let offset = 0;
      for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
      const text = new TextDecoder().decode(body);
      const raw: unknown = JSON.parse(text);
      const parsed = teamFeedSchema.parse(raw);
      const freshness = teamFeedFreshness(parsed, this.clock());
      const agents = canonicalizeFeedAgents(parsed.agents).filter(
        agent => parsed.edition !== "whitelab" || whitelabVisible(agent),
      );
      const result: DirectoryResult = {
        ...parsed,
        agents,
        count: agents.length,
        source: freshness.source,
        fetchedAt: freshness.fetchedAt,
        contractVersion: 2,
      };
      this.cached = result;
      this.retryAfter = 0;
      return result;
    })().catch(error => {
      this.retryAfter = this.clock() + 30_000;
      throw error;
    }).finally(() => { this.pending = null; });
    return this.pending;
  }

  async get(): Promise<DirectoryResult> {
    const previous = this.cached;
    const age = previous ? this.clock() - new Date(previous.fetchedAt).getTime() : Infinity;
    if (previous && age >= 0 && age < FRESH_MS) return previous;
    if (previous && age >= 0 && age < STALE_MS) {
      // Keep the UI responsive; refresh once in the background. Stale is never
      // labelled live and it expires rather than persisting inaccurate statuses.
      if (this.clock() >= this.retryAfter) {
        void this.refresh().catch(() => {
          console.warn("[TeamDirectory] refresh failed");
        });
      }
      return { ...previous, source: "stale" };
    }
    if (this.clock() < this.retryAfter) throw new Error("upstream_retry_later");
    return this.refresh();
  }
}

export const teamDirectory = new TeamDirectoryService();

export async function teamDirectoryHandler(_req: Request, res: Response) {
  res.set("Cache-Control", "no-store");
  try {
    const directory = await teamDirectory.get();
    // This route has no existing verified MC identity/owner contract. Therefore
    // it is public-only, regardless of cookies, app bearer or requested edition.
    // Never forward opaque upstream fields or current private work publicly.
    const agents = canonicalizeFeedAgents(directory.agents).filter(whitelabVisible).map(agent => ({
      name: agent.name, role: agent.role, department: agent.department,
      departmentId: agent.departmentId, department_id: agent.department_id,
      isClassified: false, is_classified: false,
    }));
    res.json({
      edition: "whitelab", agents, count: agents.length,
      source: directory.source, fetchedAt: directory.fetchedAt, contractVersion: 2,
    });
  } catch {
    console.error("[TeamDirectory] source unavailable");
    res.status(503).json({ error: "team_directory_unavailable" });
  }
}
