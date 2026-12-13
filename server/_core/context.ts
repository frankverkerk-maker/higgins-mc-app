import type { CreateExpressContextOptions } from "@trpc/server/adapters/express";
import type { User } from "../../drizzle/schema";
import { sdk } from "./sdk";

export type TrpcContext = {
  req: CreateExpressContextOptions["req"];
  res: CreateExpressContextOptions["res"];
  user: User | null;
};

/** req.path is mount-relative at /api/trpc. Mixed/unknown/account/admin batches
 * still use account authentication; input/headers never select this bypass.
 */
function isHigginsOnlyRequest(req: CreateExpressContextOptions["req"]): boolean {
  if (req.method !== "GET" && req.method !== "POST") return false;
  const raw = req.path;
  if (typeof raw !== "string" || !raw.startsWith("/")) return false;
  const paths = raw.slice(1).split(",");
  return paths.length > 0 && paths.every(path => /^higgins\.[A-Za-z][A-Za-z0-9_]*$/.test(path));
}

export async function createContext(opts: CreateExpressContextOptions): Promise<TrpcContext> {
  let user: User | null = null;

  if (isHigginsOnlyRequest(opts.req)) return { req: opts.req, res: opts.res, user };

  try {
    user = await sdk.authenticateRequest(opts.req);
  } catch (error) {
    // Authentication is optional for public procedures.
    user = null;
  }

  return {
    req: opts.req,
    res: opts.res,
    user,
  };
}
