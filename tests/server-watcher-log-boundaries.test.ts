import { afterEach, describe, expect, it, vi } from "vitest";
const push = vi.hoisted(() => ({ sendTaskCompletionNotification: vi.fn() }));
vi.mock("../server/push-service", () => push);
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("dormant local watcher logging does not disclose request/provider context", () => {
  it("logs only fixed categories, never task/agent values or raw push errors", async () => {
    vi.resetModules(); vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const watcher = await import("../server/task-watcher");
    const raw = new Error("synthetic-provider-secret");
    push.sendTaskCompletionNotification.mockRejectedValue(raw);
    watcher.initTaskWatcher(async () => ({ agentStatus: "stopped" }));
    watcher.watchTask({ taskId: "synthetic-private-task", agentName: "synthetic-private-agent" });
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      const values = [...vi.mocked(console.log).mock.calls, ...vi.mocked(console.error).mock.calls];
      expect(values.some(args => args.includes(raw))).toBe(false);
      expect(JSON.stringify(values)).not.toMatch(/synthetic-private|synthetic-provider-secret/);
      expect(watcher.getWatchedTaskCount()).toBe(0);
    } finally { watcher.stopTaskWatcher(); }
  });
});
