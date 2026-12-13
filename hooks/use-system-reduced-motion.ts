import { useEffect, useState } from "react";
import { AccessibilityInfo, Platform } from "react-native";

/** Native starts conservatively static until the accessibility preference loads. */
export function useSystemReducedMotion() {
  const [reduced, setReduced] = useState(() => Platform.OS !== "web" ||
    (typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true));
  useEffect(() => {
    let active = true;
    if (Platform.OS === "web") {
      const media = typeof window !== "undefined" ? window.matchMedia?.("(prefers-reduced-motion: reduce)") : undefined;
      if (!media) return;
      const update = () => { if (active) setReduced(media.matches); };
      update(); media.addEventListener("change", update);
      return () => { active = false; media.removeEventListener("change", update); };
    }
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (active) setReduced(value); }).catch(() => {});
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", value => { if (active) setReduced(value); });
    return () => { active = false; subscription.remove(); };
  }, []);
  return reduced;
}
