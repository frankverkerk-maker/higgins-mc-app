/** Local display preference only; it never authorizes an MC identity. */
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { Edition } from "../constants/team";

export const EDITION_STORAGE_KEY = "higgins_edition";
interface EditionContextValue {
  edition: Edition;
  setEdition: (edition: Edition) => Promise<void>;
  isInternal: boolean;
  ready: boolean;
}
const EditionContext = createContext<EditionContextValue>({
  edition: "whitelab", setEdition: async () => {}, isInternal: false, ready: false,
});

export function EditionProvider({ children }: { children: React.ReactNode }) {
  const [edition, setEditionState] = useState<Edition>("whitelab");
  const [ready, setReady] = useState(false);
  const revision = useRef(0);
  const writes = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    let mounted = true;
    const started = revision.current;
    void (async () => {
      try {
        const stored = await AsyncStorage.getItem(EDITION_STORAGE_KEY);
        if (mounted && revision.current === started) setEditionState(stored === "internal" ? "internal" : "whitelab");
      } catch {
        if (mounted && revision.current === started) setEditionState("whitelab");
      } finally {
        if (mounted) setReady(true);
      }
    })();
    return () => { mounted = false; };
  }, []);

  const setEdition = useCallback(async (next: Edition) => {
    revision.current++;
    setEditionState(next === "internal" ? "internal" : "whitelab");
    setReady(true);
    // Serialize preference writes so a late old write cannot replace the latest
    // preference. A storage failure must not strand the UI or reject a tap.
    const write = writes.current.catch(() => {}).then(() => AsyncStorage.setItem(EDITION_STORAGE_KEY, next));
    writes.current = write;
    await write.catch(() => {});
  }, []);

  return <EditionContext.Provider value={{ edition, setEdition, isInternal: ready && edition === "internal", ready }}>{children}</EditionContext.Provider>;
}
export function useEdition(): EditionContextValue { return useContext(EditionContext); }
