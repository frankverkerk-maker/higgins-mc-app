import { useCallback, useEffect, useMemo, useState } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";
import { commandSession, commandTasks } from "../lib/command-task-runtime";
import { classifyFailure, type CommandRecord, type FailureKind } from "../lib/command-task-client";

export function useCommandTasks() {
  const [records, setRecords] = useState<CommandRecord[]>([]);
  const [failure, setFailure] = useState<FailureKind>();
  const [owner, setOwner] = useState<string>();
  const refresh = useCallback(async (retryBlocked = false) => {
    try {
      const session = await commandSession();
      setOwner(session.owner);
      const next = await commandTasks.resume(retryBlocked);
      if ((await commandSession()).owner !== session.owner) return;
      setRecords(next.filter(item => item.owner === session.owner)); setFailure(undefined);
    } catch (error) { setOwner(undefined); setRecords([]); setFailure(classifyFailure(error)); }
  }, []);
  useEffect(() => commandTasks.subscribe(async next => {
    try {
      const { owner } = await commandSession();
      setOwner(owner);
      setRecords(next.filter(item => item.owner === owner));
    } catch { setOwner(undefined); setRecords([]); }
  }), []);
  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));
  useEffect(() => {
    const timer = setInterval(() => { void refresh(); }, 5_000);
    const subscription = AppState.addEventListener("change", state => { if (state === "active") void refresh(); });
    return () => { clearInterval(timer); subscription.remove(); };
  }, [refresh]);
  const visible = useMemo(() => records.filter(item => item.owner === owner), [records, owner]);
  return { owner, records: visible, failure, reconnect: () => refresh(true) };
}
