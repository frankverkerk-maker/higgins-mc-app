import { z } from "zod";
import { CommandError, MC_ORIGIN, type Session } from "./command-task-client";

export const MC_DEVICE_SESSION_KEY = "higgins_mc_device_session_v1";
export const MC_DEVICE_SESSION_HEADER = "x-higgins-device-session";

// Local normalised record for a session obtained from MC's existing verified
// passkey flow. This is NOT a session-issuance API, JWT generator or user-token adapter.
const storedSessionSchema = z.object({
  origin: z.literal(MC_ORIGIN),
  ownerId: z.string().min(1),
  deviceId: z.string().min(1),
  accessToken: z.string().min(1).max(8192),
  accessExpiresAt: z.number().positive(),
});
export type StoredMcDeviceSession = z.infer<typeof storedSessionSchema>;

export function readMcDeviceSession(raw: string | null, appOwner?: string | null, now = Date.now()): Session {
  if (!raw) throw new CommandError("auth");
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new CommandError("auth"); }
  const parsed = storedSessionSchema.safeParse(value);
  if (!parsed.success || parsed.data.accessExpiresAt <= now) throw new CommandError("auth");
  const session = parsed.data;
  if (appOwner && appOwner !== session.ownerId) throw new CommandError("forbidden");
  return { owner: session.ownerId, headers: { [MC_DEVICE_SESSION_HEADER]: session.accessToken } };
}
