import { useCallback, useMemo, useState } from "react";
import { Text, View, ScrollView, StyleSheet, Platform, Pressable, ActivityIndicator, useWindowDimensions } from "react-native";
import { useRouter } from "expo-router";
import * as Haptics from "expo-haptics";
import { TowerFloorCard } from "@/components/tower-floor-card";
import { ScreenContainer } from "@/components/screen-container";
import { useLanguage } from "@/lib/language-provider";
import { useEdition } from "@/lib/edition-provider";
import { useTeamFeed, directoryCopy } from "@/lib/team-feed";
import { projectTower } from "@/lib/tower-directory";
import { MIN_TOUCH_SIZE, mobileLayout } from "@/lib/mobile-layout";

export default function TowerScreen() {
  const { width, fontScale } = useWindowDimensions();
  const { compact } = mobileLayout(width, fontScale);
  const { t, language } = useLanguage();
  const copy = directoryCopy(language);
  const { edition, ready } = useEdition();
  const router = useRouter();
  const [expandedFloor, setExpandedFloor] = useState<number | null>(null);
  const { team, departments, edition: effectiveEdition, source, loading, error, refresh } = useTeamFeed(edition, { ready });
  const projection = useMemo(() => projectTower(
    team, departments, effectiveEdition, source === "live", t.tower.otherDepartments,
  ), [team, departments, effectiveEdition, source, t.tower.otherDepartments]);
  const live = source === "live";
  const sourceLabel = loading ? copy.refreshing : live ? copy.live : source === "stale"
    ? copy.stale : t.tower.sourceBuiltin;

  const toggleFloor = useCallback((number: number) => {
    if (Platform.OS !== "web") void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setExpandedFloor(previous => previous === number ? null : number);
  }, []);

  const requestThroughHiggins = useCallback((label: string) => {
    if (Platform.OS !== "web") void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    router.push({ pathname: "/(tabs)/chat", params: {
      prefill: `${t.tower.commandPrefix} ${label}: `,
    } });
  }, [router, t]);

  return (
    <ScreenContainer className="p-0">
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <View style={[styles.header, compact && styles.headerCompact]}>
          <Text style={[styles.towerIcon, compact && styles.iconCompact]}>🏢</Text>
          <Text style={[styles.title, compact && styles.titleCompact]}>{t.tower.title}</Text>
          <Text style={styles.subtitle}>
            {projection.floors.length} {t.tower.subtitle} · {projection.totalAgents} {t.tower.agents} · {projection.departmentCount} {t.tower.departments}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t.agents.refreshTeam}
            disabled={loading}
            accessibilityState={{ disabled: loading, busy: loading }}
            onPress={refresh}
            style={styles.sourceRow}
          >
            <View style={[styles.sourceDot, { backgroundColor: live ? "#22C55E" : source === "stale" ? "#F59E0B" : "#9BA1A6" }]} />
            <Text style={styles.sourceText}>{sourceLabel} ↻</Text>
            {loading && <ActivityIndicator size="small" color="#00D4D4" style={styles.loading} />}
          </Pressable>
          {!!error && <Text accessibilityLiveRegion="polite" style={styles.sourceText}>{error === "auth" ? copy.auth : copy.error}</Text>}
        </View>

        <View style={[styles.towerContainer, compact && styles.towerCompact]}>
          {projection.floors.map(floor => (
            <TowerFloorCard
              key={floor.number}
              floor={floor}
              expanded={expandedFloor === floor.number}
              live={live}
              agentLabel={t.tower.agents}
              longPressHint={t.tower.longPressHint}
              actionLabel={t.tower.askHiggins}
              onToggle={toggleFloor}
              onLongPress={() => requestThroughHiggins(floor.departments.map(group => group.name).join(" · "))}
            />
          ))}
        </View>
        <View style={styles.legend}>
          <View style={styles.legendRow}><View style={[styles.legendDot, { backgroundColor: "#22C55E" }]} /><Text style={styles.legendText}>{t.tower.legendPublic}</Text></View>
          {effectiveEdition === "internal" && <View style={styles.legendRow}><View style={[styles.legendDot, { backgroundColor: "#EF4444" }]} /><Text style={styles.legendText}>{t.tower.legendClassified}</Text></View>}
          <View style={styles.legendRow}><View style={styles.activeDot} /><Text style={styles.legendText}> = {t.agents.statusActive}</Text></View>
        </View>
      </ScrollView>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  scrollContent: { paddingBottom: 100 },
  header: { alignItems: "center", paddingTop: 24, paddingBottom: 16, paddingHorizontal: 20 },
  headerCompact: { paddingTop: 12, paddingBottom: 12, paddingHorizontal: 12 },
  iconCompact: { fontSize: 28, marginBottom: 4 },
  titleCompact: { fontSize: 24 },
  towerIcon: { fontSize: 40, marginBottom: 8 },
  title: { fontSize: 28, fontWeight: "700", color: "#ECEDEE", fontFamily: Platform.OS === "ios" ? "Avenir-Heavy" : undefined },
  subtitle: { fontSize: 14, color: "#9BA1A6", marginTop: 4, textAlign: "center" },
  sourceRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", marginTop: 4, padding: 6, minHeight: MIN_TOUCH_SIZE, maxWidth: "100%" },
  sourceDot: { width: 6, height: 6, borderRadius: 3, marginRight: 6 },
  sourceText: { fontSize: 12, lineHeight: 18, color: "#9BA1A6", flexShrink: 1, textAlign: "center" },
  loading: { marginLeft: 8 },
  towerContainer: { paddingHorizontal: 16, gap: 8 },
  towerCompact: { paddingHorizontal: 12 },
  legend: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 40, gap: 8 },
  legendRow: { flexDirection: "row", alignItems: "center" },
  legendDot: { width: 8, height: 8, borderRadius: 4, marginRight: 8 },
  activeDot: { width: 7, height: 7, borderRadius: 4, marginRight: 4, backgroundColor: "#22C55E" },
  legendText: { fontSize: 12, color: "#9BA1A6" },
});
