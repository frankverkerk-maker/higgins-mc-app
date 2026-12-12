/**
 * ============================================================================
 * MC-CLOUD PROXY — Vervangt de lokale higgins.* procedures
 * ============================================================================
 * Alle higgins.* tRPC calls worden doorgestuurd naar de MC-cloud backend
 * op https://higgins-dash-bbdpujw2.manus.space/api/trpc/higgins.*
 *
 * Circuit Breaker:
 * - Na 3 opeenvolgende fouten → OPEN state (30s cooldown)
 * - In OPEN state → SERVICE_UNAVAILABLE, nooit lokale uitvoering
 * - Na cooldown → HALF_OPEN state (probeert 1 request)
 * - Bij succes → CLOSED state (normaal proxyen)
 * ============================================================================
 */
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import type { TrpcContext } from "../_core/context";
import superjson from "superjson";
import { router, publicProcedure } from "../_core/trpc";

const MC_ORIGIN = "https://higgins-dash-bbdpujw2.manus.space";
const MC_BASE = `${MC_ORIGIN}/api/trpc`;
const DEVICE_HEADER = "x-higgins-device-session";
const PUBLIC_READS = new Set(["getBuilding", "getAgentStatus", "dailyBriefing"]);

export function unwrapTrpcResponse(payload: any): any {
  const resultData = payload?.result?.data;
  if (resultData && typeof resultData === "object" && "json" in resultData) {
    return superjson.deserialize(resultData);
  }
  return payload;
}

// Only the existing MC cloud may execute these procedures. No local engine fallback.
type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

const circuitBreaker = {
  state: "CLOSED" as CircuitState,
  failureCount: 0,
  lastFailureTime: 0,
  successCount: 0,
  // Configuration
  failureThreshold: 3,       // Open after 3 consecutive failures
  cooldownMs: 30_000,        // 30 seconds before trying again
  halfOpenSuccessThreshold: 2, // 2 successes in HALF_OPEN → CLOSED
};

function shouldProxy(): boolean {
  const now = Date.now();

  if (circuitBreaker.state === "CLOSED") return true;

  if (circuitBreaker.state === "OPEN") {
    // Check if cooldown has passed
    if (now - circuitBreaker.lastFailureTime >= circuitBreaker.cooldownMs) {
      circuitBreaker.state = "HALF_OPEN";
      circuitBreaker.successCount = 0;
      console.log("[MC-Proxy] Circuit breaker → HALF_OPEN (cooldown expired)");
      return true;
    }
    return false; // Still in cooldown
  }

  // HALF_OPEN — allow requests through
  return true;
}

function recordSuccess(): void {
  if (circuitBreaker.state === "HALF_OPEN") {
    circuitBreaker.successCount++;
    if (circuitBreaker.successCount >= circuitBreaker.halfOpenSuccessThreshold) {
      circuitBreaker.state = "CLOSED";
      circuitBreaker.failureCount = 0;
      console.log("[MC-Proxy] Circuit breaker → CLOSED (recovered)");
      notifyCircuitBreakerRecovered();
    }
  } else if (circuitBreaker.state === "CLOSED") {
    circuitBreaker.failureCount = 0; // Reset on success
  }
}

function recordFailure(): void {
  circuitBreaker.failureCount++;
  circuitBreaker.lastFailureTime = Date.now();
  const wasOpen = circuitBreaker.state === "OPEN";

  if (circuitBreaker.state === "HALF_OPEN") {
    circuitBreaker.state = "OPEN";
    console.log("[MC-Proxy] Circuit breaker → OPEN (half-open request failed)");
    if (!wasOpen) notifyCircuitBreakerOpen();
  } else if (circuitBreaker.failureCount >= circuitBreaker.failureThreshold) {
    circuitBreaker.state = "OPEN";
    console.log(`[MC-Proxy] Circuit breaker → OPEN (${circuitBreaker.failureCount} consecutive failures)`);
    if (!wasOpen) notifyCircuitBreakerOpen();
  }
}

// Push notification when circuit breaker opens
async function notifyCircuitBreakerOpen(): Promise<void> {
  try {
    // Dynamic import to avoid circular dependency
    const { pushTokenStore, sendExpoPushNotifications } = await import("../push-service");
    const tokens = Array.from(pushTokenStore.values()).map(r => r.token);
    if (tokens.length === 0) return;
    await sendExpoPushNotifications(tokens, {
      title: "⚠️ MC-Cloud Onbereikbaar",
      body: `Circuit breaker OPEN — ${circuitBreaker.failureCount} opeenvolgende fouten. MC-opdrachten tijdelijk niet beschikbaar; geen lokale uitvoering.`,
      data: { type: "circuit_breaker", state: "OPEN" },
      channelId: "higgins-system",
    });
    console.log("[MC-Proxy] Push notification sent: circuit breaker OPEN");
  } catch (err: any) {
    console.error("[MC-Proxy] Failed to send circuit breaker push");
  }
}

// Push notification when circuit breaker recovers
async function notifyCircuitBreakerRecovered(): Promise<void> {
  try {
    const { pushTokenStore, sendExpoPushNotifications } = await import("../push-service");
    const tokens = Array.from(pushTokenStore.values()).map(r => r.token);
    if (tokens.length === 0) return;
    await sendExpoPushNotifications(tokens, {
      title: "✅ MC-Cloud Hersteld",
      body: "Circuit breaker CLOSED — verbinding met MC-cloud is hersteld. Proxy werkt weer normaal.",
      data: { type: "circuit_breaker", state: "CLOSED" },
      channelId: "higgins-system",
    });
    console.log("[MC-Proxy] Push notification sent: circuit breaker RECOVERED");
  } catch (err: any) {
    console.error("[MC-Proxy] Failed to send circuit breaker recovery push");
  }
}

export function getCircuitBreakerStatus() {
  return {
    state: circuitBreaker.state,
    failureCount: circuitBreaker.failureCount,
    lastFailureTime: circuitBreaker.lastFailureTime,
    cooldownMs: circuitBreaker.cooldownMs,
    mcCloudUrl: MC_BASE,
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// PROXY HELPERS (with circuit breaker)
// ═══════════════════════════════════════════════════════════════════════════

function unavailable(): TRPCError {
  return new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "MC_CLOUD_UNAVAILABLE" });
}

function rejectUpstream(status: number): never {
  if (status === 401) throw new TRPCError({ code: "UNAUTHORIZED", message: "MC_DEVICE_SESSION_REQUIRED" });
  if (status === 403) throw new TRPCError({ code: "FORBIDDEN", message: "MC_DEVICE_SESSION_FORBIDDEN" });
  // Authentication/other client rejections are not cloud availability failures.
  const clientCodes = {
    400: "BAD_REQUEST", 404: "NOT_FOUND", 405: "METHOD_NOT_SUPPORTED",
    409: "CONFLICT", 412: "PRECONDITION_FAILED", 429: "TOO_MANY_REQUESTS",
  } as const;
  const code = clientCodes[status as keyof typeof clientCodes];
  if (code) throw new TRPCError({ code, message: "MC_REQUEST_REJECTED" });
  if (status >= 500) recordFailure();
  throw unavailable();
}

const deviceStatusSchema = z.object({
  paired: z.literal(true),
  deviceId: z.string().min(1),
  scopes: z.array(z.string()),
  authenticatedAt: z.union([z.string().min(1), z.number().finite()]),
});

/** Verify persistence even if the cloud procedure's enforcement is observe/off.
 * Status is device proof only, NOT an owner bridge or a locally issued scope grant.
 * MC retains all owner, per-route scope and recent-authentication decisions.
 */
async function verifyDeviceSession(token: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${MC_ORIGIN}/api/device/status`, {
      method: "GET",
      headers: { [DEVICE_HEADER]: token },
      credentials: "omit",
      redirect: "error", // A redirect must never receive this device credential.
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    recordFailure();
    throw unavailable();
  }
  if (!response.ok) rejectUpstream(response.status);
  try {
    if (!deviceStatusSchema.safeParse(await response.json()).success) throw unavailable();
  } catch {
    throw unavailable();
  }
}

async function proxyRequest(
  procedure: string, input: unknown, ctx: TrpcContext, method: "GET" | "POST",
): Promise<any> {
  const privateRequest = method === "POST" || !PUBLIC_READS.has(procedure);
  let token: string | undefined;
  if (privateRequest) {
    const value = ctx.req.headers[DEVICE_HEADER];
    // Reject ambiguous/duplicated headers. Never use CC Authorization or cookies.
    if (typeof value !== "string" || !value.trim() || value.length > 8192 || /[\s,]/.test(value)) {
      throw new TRPCError({ code: "UNAUTHORIZED", message: "MC_DEVICE_SESSION_REQUIRED" });
    }
    token = value;
  }
  if (!shouldProxy()) throw unavailable();
  if (token) await verifyDeviceSession(token);

  const serialized = JSON.stringify(superjson.serialize(input === undefined ? {} : input));
  const path = `${MC_BASE}/higgins.${procedure}`;
  let response: Response;
  try {
    response = await fetch(method === "GET" ? `${path}?input=${encodeURIComponent(serialized)}` : path, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { [DEVICE_HEADER]: token } : {}) },
      credentials: "omit",
      redirect: "error",
      ...(method === "POST" ? { body: serialized } : {}),
      signal: AbortSignal.timeout(method === "POST" ? 60_000 : 15_000),
    });
  } catch {
    // No token, private response body or potentially credential-bearing error logs.
    recordFailure();
    throw unavailable();
  }
  if (!response.ok) rejectUpstream(response.status);
  let data: any;
  try { data = await response.json(); } catch {
    recordFailure();
    throw unavailable();
  }
  if (data?.error) {
    // Keep tRPC auth errors intact even if a gateway returned an HTTP 200 envelope.
    const error = data.error.json ?? data.error;
    rejectUpstream(error.data?.httpStatus ?? 500);
  }
  let result: any;
  try { result = unwrapTrpcResponse(data); } catch {
    recordFailure();
    throw unavailable();
  }
  recordSuccess();
  return result;
}

function proxyQuery(procedure: string, input: unknown, ctx: TrpcContext): Promise<any> {
  return proxyRequest(procedure, input, ctx, "GET");
}

function proxyMutation(procedure: string, input: unknown, ctx: TrpcContext): Promise<any> {
  return proxyRequest(procedure, input, ctx, "POST");
}

// ═══════════════════════════════════════════════════════════════════════════
// HEALTH CHECK — pings MC-cloud and returns circuit breaker status
// ═══════════════════════════════════════════════════════════════════════════

export async function checkMcCloudHealth(): Promise<{
  mcCloudReachable: boolean;
  responseTimeMs: number;
  circuitBreaker: ReturnType<typeof getCircuitBreakerStatus>;
  timestamp: number;
}> {
  const start = Date.now();
  let reachable = false;

  try {
    const resp = await fetch(`https://higgins-dash-bbdpujw2.manus.space/api/health`, {
      method: "GET",
      signal: AbortSignal.timeout(10_000),
    });
    reachable = resp.ok;
    // Health reachability is not proof that authenticated procedures recovered.
    // Observing it must never advance the breaker or send recovery notifications.
  } catch {
    reachable = false;
  }

  return {
    mcCloudReachable: reachable,
    responseTimeMs: Date.now() - start,
    circuitBreaker: getCircuitBreakerStatus(),
    timestamp: Date.now(),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// ROUTER DEFINITION
// ═══════════════════════════════════════════════════════════════════════════

export const mcProxyRouter = router({
  // ═══════════════════════════════════════════════════════════════════════════
  // QUERIES — doorgestuurd naar MC-cloud
  // ═══════════════════════════════════════════════════════════════════════════

  getBuilding: publicProcedure
    .input(z.any().optional())
    .query(async ({ input, ctx }) => proxyQuery("getBuilding", input, ctx)),

  getAgentStatus: publicProcedure
    .input(z.any().optional())
    .query(async ({ input, ctx }) => proxyQuery("getAgentStatus", input, ctx)),

  morningBrief: publicProcedure
    .input(z.any().optional())
    .query(async ({ input, ctx }) => proxyQuery("morningBrief", input, ctx)),

  dailyBriefing: publicProcedure
    .input(z.any().optional())
    .query(async ({ input, ctx }) => proxyQuery("dailyBriefing", input, ctx)),

  getPendingApprovals: publicProcedure
    .input(z.any().optional())
    .query(async ({ input, ctx }) => proxyQuery("getPendingApprovals", input, ctx)),

  getTaskStatus: publicProcedure
    .input(z.any().optional())
    .query(async ({ input, ctx }) => proxyQuery("getTaskStatus", input, ctx)),

  // ═══════════════════════════════════════════════════════════════════════════
  // MUTATIONS — doorgestuurd naar MC-cloud
  // ═══════════════════════════════════════════════════════════════════════════

  chat: publicProcedure
    .input(z.object({
      message: z.string(),
      requestId: z.string().regex(/^[a-zA-Z0-9_-]{8,128}$/).optional(),
      history: z.array(z.object({ role: z.string(), content: z.string() })).optional(),
      userName: z.string().optional(),
      language: z.string().optional(),
      audioTranscript: z.string().optional(),
      confirmDelegation: z.object({
        targetAgent: z.string(),
        taskDescription: z.string(),
        audioTranscript: z.string().optional(),
        additionalTargets: z.array(z.object({
          agent: z.string(),
          task: z.string().optional(),
        })).optional(),
      }).optional(),
    }))
    .mutation(async ({ input, ctx }) => proxyMutation("chat", input, ctx)),

  speak: publicProcedure
    .input(z.object({
      text: z.string(),
      voiceId: z.string().optional(),
      language: z.string().optional(),
      agentName: z.string().optional(),
    }))
    .mutation(async ({ input, ctx }) => proxyMutation("speak", input, ctx)),

  transcribe: publicProcedure
    .input(z.object({
      audioBase64: z.string(),
      language: z.string().optional(),
      mimeType: z.string().optional(),
    }))
    .mutation(async ({ input, ctx }) => proxyMutation("transcribe", input, ctx)),

  transcribeMeeting: publicProcedure
    .input(z.object({
      audioBase64: z.string(),
      language: z.string().optional(),
      duration: z.number().optional(),
      mimeType: z.string().optional(),
      userName: z.string().optional(),
    }))
    .mutation(async ({ input, ctx }) => proxyMutation("transcribeMeeting", input, ctx)),

  voiceClone: publicProcedure
    .input(z.object({
      audioBase64: z.string(),
      name: z.string().optional(),
      mimeType: z.string().optional(),
      removeBackgroundNoise: z.boolean().optional(),
    }))
    .mutation(async ({ input, ctx }) => proxyMutation("voiceClone", input, ctx)),

  uploadPdf: publicProcedure
    .input(z.object({
      base64: z.string().optional(),
      url: z.string().optional(),
      fileName: z.string().optional(),
      instruction: z.string().optional(),
      language: z.string().optional(),
      mimeType: z.string().optional(),
      userName: z.string().optional(),
    }))
    .mutation(async ({ input, ctx }) => proxyMutation("uploadPdf", input, ctx)),

  generatePdf: publicProcedure
    .input(z.object({
      content: z.string().optional(),
      title: z.string().optional(),
      language: z.string().optional(),
      userName: z.string().optional(),
      messages: z.array(z.any()).optional(),
    }).passthrough())
    .mutation(async ({ input, ctx }) => proxyMutation("generatePdf", input, ctx)),

  exportChat: publicProcedure
    .input(z.object({
      messages: z.array(z.object({
        role: z.string(),
        content: z.string(),
        timestamp: z.any().optional(),
        type: z.string().optional(),
        assignedAgent: z.string().optional(),
        audioAttached: z.boolean().optional(),
      })),
      userName: z.string().optional(),
      language: z.string().optional(),
    }))
    .mutation(async ({ input, ctx }) => proxyMutation("exportChat", input, ctx)),

  activateAgent: publicProcedure
    .input(z.object({
      agentName: z.string(),
      active: z.boolean().optional(),
    }))
    .mutation(async ({ input, ctx }) => proxyMutation("activateAgent", input, ctx)),

  processApproval: publicProcedure
    .input(z.object({
      approvalId: z.string(),
      action: z.enum(["approve", "reject"]),
      agentName: z.string().optional(),
      actionDescription: z.string().optional(),
      userName: z.string().optional(),
    }))
    .mutation(async ({ input, ctx }) => proxyMutation("processApproval", input, ctx)),

  confirmDelegation: publicProcedure
    .input(z.object({
      targetAgent: z.string(),
      taskDescription: z.string(),
      audioTranscript: z.string().optional(),
      userName: z.string().optional(),
      additionalTargets: z.array(z.object({
        agent: z.string(),
        task: z.string().optional(),
      })).optional(),
    }))
    .mutation(async ({ input, ctx }) => proxyMutation("confirmDelegation", input, ctx)),

  checkBreakingNews: publicProcedure
    .input(z.object({ lang: z.string().optional() }))
    .mutation(async ({ input, ctx }) => proxyMutation("checkBreakingNews", input, ctx)),

  registerPushToken: publicProcedure
    .input(z.object({
      token: z.string(),
      platform: z.string().optional(),
      language: z.string().optional(),
    }))
    .mutation(async ({ input, ctx }) => proxyMutation("registerPushToken", input, ctx)),
});
