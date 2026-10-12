import { useEffect, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import Animated, {
  Easing, FadeInDown, FadeOutUp, interpolateColor, LinearTransition,
  useAnimatedStyle, useReducedMotion, useSharedValue, withTiming,
} from "react-native-reanimated";
import type { TowerFloor } from "@/lib/tower-directory";
import { TOWER_MOTION_MS, towerMotionTarget } from "@/lib/tower-motion";
import { MIN_TOUCH_SIZE, mobileLayout } from "@/lib/mobile-layout";

export const FLOOR_COLORS: Record<string, string> = {
  executive: "#FFD700", "einstein-lab": "#A855F7", finance: "#22C55E",
  technology: "#3B82F6", marketing: "#F97316", enterprise: "#06B6D4",
  fmc: "#EC4899", jlc: "#8B5CF6", mtd: "#EF4444", uta: "#DC2626",
  "task-force-ghost": "#8B929B",
};

export function floorNumberLabel(number: number): string {
  return number < 0 ? `B${Math.abs(number)}` : String(number);
}

type Props = {
  floor: TowerFloor;
  expanded: boolean;
  live: boolean;
  agentLabel: string;
  longPressHint: string;
  actionLabel: string;
  onToggle: (number: number) => void;
  onLongPress: (label: string) => void;
};

const ease = Easing.out(Easing.cubic);
const layoutTransition = LinearTransition.duration(TOWER_MOTION_MS.layout).easing(ease);
const enter = FadeInDown.duration(TOWER_MOTION_MS.enter).easing(ease);
const exit = FadeOutUp.duration(TOWER_MOTION_MS.exit).easing(ease);

/** Only the header toggles. Reading, scrolling or tapping an agent never closes it. */
export function TowerFloorCard({
  floor, expanded, live, agentLabel, longPressHint, actionLabel, onToggle, onLongPress,
}: Props) {
  const { width, fontScale } = useWindowDimensions();
  const { compact, stackedAgentDetails } = mobileLayout(width, fontScale);
  const reducedMotion = useReducedMotion();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pressed, setPressed] = useState(false);
  const highlighted = useSharedValue(expanded ? 0.68 : 0);
  const pressure = useSharedValue(0);
  const arrow = useSharedValue(expanded ? 1 : 0);
  const color = FLOOR_COLORS[floor.departments[0]?.id] ?? "#68D3D0";
  const baseBorder = floor.restricted ? "#3D1F1F" : "#2A2D32";
  const baseBackground = floor.restricted ? "#1A1518" : "#1A1D21";
  const litBackground = floor.restricted ? "#291B23" : "#1B282B";

  useEffect(() => {
    const target = towerMotionTarget({ hovered, focused, pressed, expanded, reducedMotion });
    highlighted.value = withTiming(target.highlight, { duration: target.highlightDuration, easing: ease });
    pressure.value = withTiming(target.pressure, { duration: target.pressDuration, easing: ease });
    arrow.value = withTiming(target.arrow, { duration: target.arrowDuration, easing: ease });
  }, [expanded, hovered, focused, pressed, reducedMotion, highlighted, pressure, arrow]);

  const cardStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(highlighted.value, [0, 1], [baseBackground, litBackground]),
    borderColor: interpolateColor(highlighted.value, [0, 1], [baseBorder, color]),
    transform: [{ scale: 1 + highlighted.value * 0.006 - pressure.value * 0.018 }],
  }), [baseBackground, litBackground, baseBorder, color]);
  const barStyle = useAnimatedStyle(() => ({ opacity: 0.65 + highlighted.value * 0.35, width: 4 + highlighted.value * 2 }));
  const arrowStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${arrow.value * 90}deg` }], opacity: 0.55 + highlighted.value * 0.45 }));

  return (
    <Animated.View layout={reducedMotion ? undefined : layoutTransition} style={[styles.card, cardStyle]}>
      <Animated.View pointerEvents="none" style={[styles.accentBar, { backgroundColor: color }, barStyle]} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${floorNumberLabel(floor.number)} ${floor.label}, ${floor.totalAgents} ${agentLabel}`}
        accessibilityState={{ expanded }}
        aria-expanded={expanded}
        onPress={() => onToggle(floor.number)}
        onLongPress={() => onLongPress(floor.label)}
        delayLongPress={500}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        style={[styles.header, compact && styles.headerCompact]}
      >
        <View style={styles.numberBadge}>
          <Text style={styles.numberText}>{floorNumberLabel(floor.number)}</Text>
        </View>
        <View style={styles.floorInfo}>
          <Text style={[styles.floorName, compact && styles.floorNameCompact]}>{floor.label}</Text>
          {!compact && <Text style={styles.floorDesc} numberOfLines={2}>{floor.departments.map(group => group.name).join(" · ")}</Text>}
        </View>
        {floor.restricted && <Text style={styles.restricted}>🔒</Text>}
        <View style={styles.statusColumn}>
          {live && floor.activeCount > 0 && !compact && (
            <View style={styles.activeRow}><View style={styles.activeDot} /><Text style={styles.activeCount}>{floor.activeCount}</Text></View>
          )}
          <Text style={[styles.agentCount, { color }]}>{floor.totalAgents}</Text>
        </View>
        <Animated.Text style={[styles.arrow, { color }, arrowStyle]} aria-hidden>›</Animated.Text>
      </Pressable>
      {expanded && (
        <Animated.View entering={reducedMotion ? undefined : enter} exiting={reducedMotion ? undefined : exit}
          style={[styles.agentList, compact && styles.agentListCompact]}>
          {floor.departments.map(group => (
            <View key={group.id} style={styles.departmentGroup}>
              <View style={styles.departmentHeader}>
                <Text style={[styles.departmentTitle, { color: FLOOR_COLORS[group.id] ?? "#ECEDEE" }]}>{group.name} · {group.agents.length}</Text>
                {group.classified && <Text style={styles.classifiedTag}>CLASSIFIED</Text>}
              </View>
              {group.agents.map(agent => (
                <View key={`${group.id}:${agent.name}`} style={styles.agentRow}>
                  <View style={[styles.agentDot, { backgroundColor: live && (agent.status === "active" || agent.status === "busy") ? "#22C55E" : "#4A5568" }]} />
                  <View style={[styles.agentDetails, stackedAgentDetails && styles.agentDetailsStacked]}>
                    <Text style={styles.agentName}>{agent.name}</Text>
                    <Text style={[styles.agentRole, stackedAgentDetails && styles.agentRoleStacked]} numberOfLines={stackedAgentDetails ? 3 : 1}>
                      {live && agent.currentTask ? agent.currentTask : agent.role}
                    </Text>
                  </View>
                  {agent.name === group.head && <View style={[styles.headBadge, { borderColor: FLOOR_COLORS[group.id] ?? "#5A6472" }]}><Text style={styles.headText}>HEAD</Text></View>}
                </View>
              ))}
            </View>
          ))}
          <Pressable accessibilityRole="button" accessibilityLabel={`${actionLabel}: ${floor.label}`}
            onPress={() => onLongPress(floor.label)}
            style={({ pressed: actionPressed }) => [styles.higginsAction, { borderColor: color }, actionPressed && styles.actionPressed]}>
            <Text style={[styles.higginsActionText, { color }]}>{actionLabel} →</Text>
          </Pressable>
          {!compact && <Text style={styles.longPressHint}>{longPressHint}</Text>}
        </Animated.View>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 12, overflow: "hidden", borderWidth: 1 },
  accentBar: { position: "absolute", left: 0, top: 0, bottom: 0 },
  header: { flexDirection: "row", alignItems: "center", padding: 14, minHeight: 64, cursor: Platform.OS === "web" ? "pointer" : undefined },
  headerCompact: { paddingHorizontal: 12, paddingVertical: 12 },
  numberBadge: { width: 32, height: 32, flexShrink: 0, borderRadius: 8, backgroundColor: "#252830", alignItems: "center", justifyContent: "center", marginRight: 10 },
  numberText: { fontSize: 13, fontWeight: "700", color: "#ECEDEE" },
  floorInfo: { flex: 1, minWidth: 0 },
  floorName: { fontSize: 15, lineHeight: 21, fontWeight: "600", color: "#ECEDEE", flexShrink: 1 },
  floorNameCompact: { fontSize: 14, lineHeight: 20 },
  floorDesc: { fontSize: 12, color: "#9BA1A6", marginTop: 2 },
  restricted: { fontSize: 14, marginHorizontal: 4 },
  statusColumn: { alignItems: "flex-end", justifyContent: "center", minWidth: 28, marginLeft: 6 },
  activeRow: { flexDirection: "row", alignItems: "center", marginBottom: 2 },
  activeDot: { width: 7, height: 7, borderRadius: 4, marginRight: 4, backgroundColor: "#22C55E" },
  activeCount: { fontSize: 11, fontWeight: "600", color: "#22C55E" },
  agentCount: { fontSize: 18, fontWeight: "700" },
  arrow: { fontSize: 24, fontWeight: "300", marginLeft: 7, width: 17, textAlign: "center" },
  agentList: { paddingHorizontal: 14, paddingBottom: 14 },
  agentListCompact: { paddingHorizontal: 12, paddingBottom: 12 },
  departmentGroup: { borderTopWidth: 1, borderTopColor: "#2A2D32", paddingTop: 9, paddingBottom: 6 },
  departmentHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 6, marginBottom: 5 },
  departmentTitle: { fontSize: 13, lineHeight: 19, fontWeight: "700", flex: 1, minWidth: 0 },
  classifiedTag: { fontSize: 9, fontWeight: "700", color: "#EF4444" },
  agentRow: { flexDirection: "row", alignItems: "center", paddingVertical: 8 },
  agentDot: { width: 6, height: 6, borderRadius: 3, marginRight: 10, flexShrink: 0 },
  agentDetails: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 },
  agentDetailsStacked: { flexDirection: "column", alignItems: "stretch", gap: 2 },
  agentName: { fontSize: 14, lineHeight: 20, fontWeight: "500", color: "#ECEDEE", flexShrink: 1 },
  agentRole: { fontSize: 12, lineHeight: 18, color: "#A9B2BE", flex: 1, minWidth: 0 },
  agentRoleStacked: { flex: 0 },
  headBadge: { borderWidth: 1, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2, marginLeft: 6, flexShrink: 0 },
  headText: { fontSize: 9, fontWeight: "700", color: "#ECEDEE" },
  higginsAction: { minHeight: MIN_TOUCH_SIZE, alignItems: "center", justifyContent: "center", paddingVertical: 10, paddingHorizontal: 12, borderWidth: 1, borderRadius: 10, marginTop: 8, backgroundColor: "rgba(255,255,255,0.04)" },
  higginsActionText: { fontSize: 13, lineHeight: 20, fontWeight: "600", textAlign: "center" },
  actionPressed: { opacity: 0.7 },
  longPressHint: { fontSize: 11, color: "#9BA1A6", fontStyle: "italic", marginTop: 10, textAlign: "center" },
});
