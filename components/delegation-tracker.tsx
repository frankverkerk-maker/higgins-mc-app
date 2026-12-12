import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { commandSession, commandTransport } from "../lib/command-task-runtime";
import { classifyFailure, CommandError, type CommandRecord } from "../lib/command-task-client";
import { CommandTaskStatus } from "./command-task-status";

type TaskStatus = "running" | "stopped" | "error" | "waiting";
interface Props {
  taskId: string;
  agentName: string;
  language?: string;
  userName?: string;
  onComplete?: (status: TaskStatus, resultText: string | null) => void;
}

// Existing higgins.getTaskStatus only. No mutation, fallback engine or task cancellation.
export function DelegationTracker({ taskId, agentName, language = "nl", onComplete }: Props) {
  const [record, setRecord] = useState<Pick<CommandRecord, "state" | "failure">>({ state: "processing" });
  const [result, setResult] = useState<string | null>(null);
  const [reconnect, setReconnect] = useState(0);
  const completed = useRef<string | undefined>(undefined);
  const callback = useRef(onComplete);
  callback.current = onComplete;
  useEffect(() => {
    if (completed.current === taskId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();
    let owner: string;
    const poll = async () => {
      if (!active || completed.current === taskId) return;
      try {
        owner ??= (await commandSession()).owner;
        if (Date.now() - started >= 30 * 60_000) throw new CommandError("timeout");
        const next = await commandTransport.task(taskId, owner, language);
        if (!active) return;
        const text = next.higginsResponse || next.lastMessage || null;
        if (next.agentStatus === "stopped" || next.agentStatus === "error") {
          if (next.agentStatus === "stopped" && !text?.trim()) throw new CommandError("protocol");
          const failed = next.agentStatus === "error";
          setRecord({ state: failed ? "failed" : "completed", failure: failed ? "provider" : undefined });
          setResult(text);
          completed.current = taskId;
          callback.current?.(next.agentStatus, text);
          return;
        }
        setRecord({ state: "processing" });
        timer = setTimeout(poll, 5_000); // Sequential, never overlapping polls.
      } catch (error) {
        if (active) setRecord({ state: "blocked", failure: classifyFailure(error) });
      }
    };
    setRecord({ state: "processing" }); setResult(null);
    void poll();
    return () => { active = false; if (timer) clearTimeout(timer); };
  }, [taskId, language, reconnect]);
  return (
    <View style={{ marginTop: 8 }}>
      <Text style={{ color: "#00D4D4", fontSize: 12 }}>{agentName}</Text>
      <CommandTaskStatus record={record} language={language} onReconnect={() => setReconnect(value => value + 1)} />
      {result && <Text style={{ color: "#E8EDF2", fontSize: 12, lineHeight: 18 }}>{result}</Text>}
    </View>
  );
}
