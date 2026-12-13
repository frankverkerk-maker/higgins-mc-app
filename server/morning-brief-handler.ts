import type { Request, Response } from "express";

type LegacyBrief = {
  brief: string;
  date: string;
  generatedAt: string;
  topics: { ai: string; crypto: string; priorities: string[]; teamStatus: string };
};

export function getLatestMorningBrief(): LegacyBrief | null {
  return null;
}

/** MC alone owns briefing generation. Keep the existing route disabled in every
 * environment, before authentication, providers, cache writes or push.
 */
export async function morningBriefScheduledHandler(_req: Request, res: Response, _lang?: string) {
  res.set("Cache-Control", "no-store");
  return res.status(503).json({ error: "LEGACY_LOCAL_EXECUTION_DISABLED" });
}
