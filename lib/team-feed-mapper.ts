import { z } from "zod";
import { DEPARTMENTS, TEAM, type Agent, type Edition } from "../constants/team";

/** External MC records are untrusted until parsed at the boundary. Unknown fields
 * are deliberately stripped: the public route must not serialize opaque data. */
export const feedAgentSchema = z.object({
  name: z.string().trim().min(1).max(128),
  role: z.string().trim().min(1).max(255),
  department: z.string().trim().min(1).max(128),
  departmentId: z.string().trim().max(128).optional(),
  department_id: z.string().trim().max(128).optional(),
  displayName: z.string().trim().max(128).optional(),
  isClassified: z.union([z.number(), z.boolean()]).optional(),
  is_classified: z.union([z.number(), z.boolean()]).optional(),
  isActive: z.union([z.number(), z.boolean()]).optional(),
  is_active: z.union([z.number(), z.boolean()]).optional(),
  status: z.string().trim().max(128).optional(),
  currentTask: z.string().trim().max(8192).nullable().optional(),
  current_task: z.string().trim().max(8192).nullable().optional(),
  model: z.string().trim().max(255).optional(),
  provider: z.string().trim().max(128).optional(),
  reportsTo: z.string().trim().max(128).optional(),
  specialties: z.array(z.string().trim().max(255)).max(32).optional(),
});

export const teamFeedSchema = z.object({
  edition: z.enum(["internal", "whitelab"]),
  count: z.number().int().nonnegative().optional(),
  agents: z.array(feedAgentSchema).max(500),
  directorySource: z.string().max(255).optional(),
  directoryVersion: z.union([z.number(), z.string().max(128)]).optional(),
  source: z.enum(["live", "stale"]).optional(),
  fetchedAt: z.string().max(128).optional(),
});

export type FeedAgent = z.infer<typeof feedAgentSchema>;
export type TeamFeed = z.infer<typeof teamFeedSchema>;
export const TEAM_FRESH_MS = 30_000;
export const TEAM_MAX_AGE_MS = 10 * 60_000;

/** Receipt time never renews source age. Legacy live feeds without a timestamp
 * are timestamped at first receipt; stale feeds always require their origin. */
export function teamFeedFreshness(feed: Pick<TeamFeed, "source" | "fetchedAt">, now: number) {
  const origin = feed.fetchedAt === undefined && feed.source !== "stale"
    ? now : Date.parse(feed.fetchedAt ?? "");
  if (!Number.isFinite(origin) || origin > now || now - origin >= TEAM_MAX_AGE_MS) {
    throw new Error("invalid_feed_origin");
  }
  return {
    origin,
    fetchedAt: new Date(origin).toISOString(),
    source: feed.source === "stale" || now - origin >= TEAM_FRESH_MS ? "stale" as const : "live" as const,
  };
}

export function effectiveTeamEdition(local: Edition, remote: Edition): Edition {
  return local === "whitelab" || remote === "whitelab" ? "whitelab" : "internal";
}

const departmentById = new Map(DEPARTMENTS.map(dept => [dept.id, dept]));
const departmentByName = new Map(DEPARTMENTS.map(dept => [dept.name, dept]));
const normalizeId = (id?: string) => id?.trim().toLowerCase() || undefined;
const departmentId = (agent: FeedAgent) => normalizeId(agent.department_id) ?? normalizeId(agent.departmentId);

/** Prefer the stable department code; labels are not authorization evidence. */
export function canonicalDepartment(agent: FeedAgent): string {
  const id = departmentId(agent);
  return (id && departmentById.get(id)?.name) || agent.department.trim();
}

function classified(agent: FeedAgent): boolean {
  const department = canonicalDepartment(agent);
  return Boolean(agent.is_classified) || Boolean(agent.isClassified)
    || !!(normalizeId(agent.department_id) && !departmentById.has(normalizeId(agent.department_id)!))
    || !!(normalizeId(agent.departmentId) && !departmentById.has(normalizeId(agent.departmentId)!))
    || !!departmentById.get(normalizeId(agent.department_id) ?? "")?.classified
    || !!departmentById.get(normalizeId(agent.departmentId) ?? "")?.classified
    || !!departmentByName.get(agent.department.trim())?.classified
    || TEAM.some(builtin => builtin.name === canonicalAgentName(agent)
      && builtin.department === department && builtin.isClassified);
}

/** Normalize first; any classified evidence wins. Unknown/conflicting ids fail
 * closed for public output even when their display label looks public. */
export function whitelabVisible(agent: FeedAgent): boolean {
  const id = departmentId(agent);
  const otherId = normalizeId(agent.departmentId);
  const department = id ? departmentById.get(id) : departmentByName.get(canonicalDepartment(agent));
  return !!department && !department.classified && !classified(agent)
    && !(id && otherId && id !== otherId);
}

function executiveManager(agent: FeedAgent): boolean {
  return canonicalDepartment(agent) === "Executive Office"
    && /\b(office manager|receptionist|receptioniste)\b/i.test(agent.role);
}

/** No blanket rename: the two JLC specialists are different agents. */
export function canonicalAgentName(agent: FeedAgent): string {
  return agent.name === "Elena" && executiveManager(agent) ? "Nathalie" : agent.name;
}

export function agentIdentity(agent: Pick<Agent, "department" | "name">): string {
  return `${agent.department}\0${agent.name}`;
}

/** One current record per logical Office Manager; no cross-department merge. */
export function canonicalizeFeedAgents(agents: FeedAgent[]): FeedAgent[] {
  const active = agents.filter(agent => agent.is_active !== 0 && agent.is_active !== false
    && agent.isActive !== 0 && agent.isActive !== false);
  const hasRealManager = active.some(agent => agent.name === "Nathalie" && executiveManager(agent));
  const seen = new Set<string>();
  return active.flatMap(agent => {
    if (hasRealManager && agent.name === "Elena" && executiveManager(agent)) return [];
    const name = canonicalAgentName(agent);
    const department = canonicalDepartment(agent);
    const key = agentIdentity({ department, name });
    if (seen.has(key)) throw new Error(`ambiguous_agent_identity: ${key.replace("\0", "/")}`);
    seen.add(key);
    const id = departmentId(agent) ?? departmentByName.get(department)?.id;
    return [{
      ...agent,
      name,
      department,
      departmentId: id,
      department_id: id,
      displayName: agent.name === "Elena Vasquez" ? "Elena Vasquez" :
        name !== agent.name ? name : agent.displayName,
      // Resolve conflicts before normalizing both id fields.
      isClassified: classified(agent) || !!(id && normalizeId(agent.departmentId) && id !== normalizeId(agent.departmentId)),
      is_classified: classified(agent) || !!(id && normalizeId(agent.departmentId) && id !== normalizeId(agent.departmentId)),
      isActive: agent.is_active ?? agent.isActive,
      currentTask: agent.current_task ?? agent.currentTask,
    }];
  });
}

export function mergeFeedAgent(feed: FeedAgent, builtin?: Agent): Agent {
  return {
    name: canonicalAgentName(feed),
    role: feed.role,
    department: canonicalDepartment(feed),
    isClassified: classified(feed) || !!builtin?.isClassified,
    model: feed.model ?? builtin?.model,
    provider: feed.provider ?? builtin?.provider,
    team: builtin?.team,
    reportsTo: feed.reportsTo ?? builtin?.reportsTo,
    specialties: feed.specialties ?? builtin?.specialties,
    isOrchestrator: builtin?.isOrchestrator,
    isAddOn: builtin?.isAddOn,
    status: feed.status,
    currentTask: feed.currentTask ?? feed.current_task ?? null,
  };
}

export function mapTeamFeedAgents(feedAgents: FeedAgent[], builtinTeam: Agent[]): Agent[] {
  const builtinByIdentity = new Map(builtinTeam.map(agent => [agentIdentity(agent), agent]));
  return canonicalizeFeedAgents(feedAgents).map(agent => mergeFeedAgent(agent, builtinByIdentity.get(agentIdentity(agent))));
}

/** Preserve previously unknown departments instead of hiding new agents. */
export function extraFeedDepartments(agents: Agent[]): string[] {
  return [...new Set(agents.map(agent => agent.department))]
    .filter(name => !departmentByName.has(name)).sort();
}
