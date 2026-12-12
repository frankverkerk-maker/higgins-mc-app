import { View, Text, ScrollView, StyleSheet, Platform, Pressable } from "react-native";
import { useState } from "react";
import * as Haptics from "expo-haptics";
import { ScreenContainer } from "@/components/screen-container";
import { HigginsAvatar } from "@/components/higgins-avatar";
import { LanguageSwitcher } from "@/components/language-switcher";
import { AppBackground } from "@/components/app-background";
import { useLanguage } from "@/lib/language-provider";
import { useEdition } from "@/lib/edition-provider";
import { useTeamFeed, directoryCopy } from "@/lib/team-feed";
import { agentIdentity } from "@/lib/team-feed-mapper";
import type { Agent } from "@/constants/team";

// ─── Design tokens ────────────────────────────────────────────────────────────
const C = {
  bg:         "#0A0C0E",
  surface:    "#111418",
  surface2:   "#161B21",
  border:     "#1E2530",
  cyan:       "#00D4D4",
  cyanDim:    "rgba(0,212,212,0.12)",
  cyanBorder: "rgba(0,212,212,0.25)",
  text:       "#E8EDF2",
  muted:      "#5A6472",
  green:      "#00D4A0",
  greenDim:   "rgba(0,212,160,0.15)",
  amber:      "#F5A623",
  amberDim:   "rgba(245,166,35,0.12)",
  purple:     "#A78BFA",
  purpleDim:  "rgba(167,139,250,0.12)",
  red:        "#FF6B6B",
  redDim:     "rgba(239,68,68,0.10)",
};
const FONT      = Platform.OS === "ios" ? "Avenir" : undefined;
const FONT_BOLD = Platform.OS === "ios" ? "Avenir-Heavy" : undefined;

// Departement kleur mapping (display naam → kleur)
const DEPT_COLORS: Record<string, { bg: string; text: string }> = {
  "Executive Office":           { bg: C.cyanDim,               text: C.cyan },
  "Einstein Lab":               { bg: "rgba(236,72,153,0.12)", text: "#F472B6" },
  "Finance":                    { bg: "rgba(239,68,68,0.12)",  text: "#F87171" },
  "Technology Division":        { bg: C.purpleDim,             text: C.purple },
  "Marketing & Creative":       { bg: "rgba(251,191,36,0.12)", text: "#FBBF24" },
  "Enterprise Operations":      { bg: "rgba(56,189,248,0.12)", text: "#38BDF8" },
  "Functional Medicine Center": { bg: "rgba(52,211,153,0.12)", text: "#34D399" },
  "Justitia Legal Council":     { bg: "rgba(99,102,241,0.12)", text: "#818CF8" },
  // Classified — rood/donker accent
  "Morgan Trading Desk":        { bg: C.redDim, text: C.red },
  "Ultra Trust Agency":         { bg: C.redDim, text: C.red },
  "Task Force Ghost":           { bg: C.redDim, text: C.red },
};

// Initiaal voor agent avatar
function agentInitial(name: string) {
  return name.replace(/^(Dr\.|Prof\.)\s+/, "").charAt(0).toUpperCase();
}

const STATUS_COLORS = {
  active: C.green,
  busy:   C.amber,
  idle:   C.muted,
  offline: C.red,
  unknown: C.muted,
};

function haptic(style: Haptics.ImpactFeedbackStyle = Haptics.ImpactFeedbackStyle.Light) {
  if (Platform.OS !== "web") {
    try { void Haptics.impactAsync(style).catch(() => {}); } catch (_) {}
  }
}

export default function TeamPulseScreen() {
  const { t, language } = useLanguage();
  const copy = directoryCopy(language);
  const { edition: fallbackEdition, ready } = useEdition();
  const { team: TEAM, departments: DEPARTMENTS, source, loading, error, refresh } = useTeamFeed(fallbackEdition, { ready });
  const DEPARTMENT_ORDER = DEPARTMENTS.map(d => d.name);
  const [expandedAgent, setExpandedAgent] = useState<string | null>(null);
  const coreTeam = [["Higgins", "Executive Office"], ["Nathalie", "Executive Office"], ["Gary", "Marketing & Creative"], ["Warren", "Finance"]]
    .flatMap(([name, department]) => TEAM.filter(agent => agent.name === name && agent.department === department));

  // Never invent status or current work when MC is stale or unavailable.
  const getActivity = (agent: Agent) => {
    const raw = source === "live" ? agent?.status : undefined;
    const status: keyof typeof STATUS_COLORS =
      raw === "active" ? "active" : raw === "busy" ? "busy" :
      raw === "standby" || raw === "idle" ? "idle" : raw === "offline" ? "offline" : "unknown";
    const task = source === "live" ? agent.currentTask : null;
    const label = status === "unknown" ? t.agents.statusUnknown : status === "active" ? t.agents.statusActive : status === "busy" ? t.agents.statusBusy : status === "offline" ? t.agents.statusOffline : t.agents.statusStandby;
    return { status, task, text: task || label };
  };

  const handleAgentPress = (name: string) => {
    haptic(Haptics.ImpactFeedbackStyle.Light);
    setExpandedAgent(prev => prev === name ? null : name);
  };

  return (
    <ScreenContainer containerClassName="bg-background">
      <AppBackground>
      <ScrollView
        style={{ flex: 1, backgroundColor: "transparent" }}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 40 }}
      >
        {/* ── Header ── */}
        <View style={s.header}>
          <View style={{ flex: 1 }}>
            <Text style={s.headerLabel}>{t.agents.subtitle.toUpperCase()}</Text>
            <Text style={s.headerTitle}>{t.agents.title}</Text>
            <Text style={s.headerSub}>{TEAM.length} {copy.agents} · {DEPARTMENTS.length} {t.agents.departmentsPlural}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.agents.refreshTeam}
              accessibilityState={{ disabled: loading, busy: loading }}
              disabled={loading}
              onPress={refresh}
              style={s.sourceRow}
            >
              <View style={[s.sourceDot, { backgroundColor: source === "live" ? C.green : source === "stale" ? C.amber : C.muted }]} />
              <Text style={s.sourceText}>
                {loading ? copy.refreshing : source === "live" ? copy.live : source === "stale" ? copy.stale : t.agents.sourceBuiltin}  ↻
              </Text>
            </Pressable>
            {!!error && <Text accessibilityLiveRegion="polite" style={s.sourceText}>{error === "auth" ? copy.auth : copy.error}</Text>}
          </View>
          <LanguageSwitcher />
        </View>

        {/* ── Live activiteit (kernteam) ── */}
        <View style={s.section}>
          <Text style={s.sectionTitle}>{copy.core}</Text>
          <View style={s.card}>
            {coreTeam.length === 0 && <Text style={s.emptyRow}>{copy.empty}</Text>}
            {coreTeam.map((agent, i) => {
              const name = agent.name;
              const identity = agentIdentity(agent);
              const act = getActivity(agent);
              const isHiggins = name === "Higgins";
              const isExpanded = expandedAgent === identity;
              return (
                <Pressable
                  key={identity}
                  accessibilityRole="button"
                  accessibilityLabel={`${copy.details}: ${name}, ${agent.department}`}
                  accessibilityState={{ expanded: isExpanded }}
                  style={({ pressed }) => [s.pulseRow, i > 0 && s.rowBorder, pressed && { opacity: 0.75 }]}
                  onPress={() => handleAgentPress(identity)}
                >
                  <View style={[s.statusDot, { backgroundColor: STATUS_COLORS[act.status] }]} />
                  {isHiggins
                    ? <HigginsAvatar size={36} />
                    : (
                      <View style={[s.agentAvatar, { backgroundColor: DEPT_COLORS[agent?.department ?? ""]?.bg ?? C.surface2 }]}>
                        <Text style={[s.agentAvatarText, { color: DEPT_COLORS[agent?.department ?? ""]?.text ?? C.muted }]}>
                          {agentInitial(name)}
                        </Text>
                      </View>
                    )
                  }
                  <View style={{ flex: 1 }}>
                    <Text style={s.agentName}>{name}</Text>
                    <Text style={s.agentTask}>{act.text}</Text>
                    {isExpanded && agent && (
                      <Text style={[s.agentTask, { color: C.cyan, marginTop: 4 }]}>{agent.role}</Text>
                    )}
                  </View>
                  <View style={[s.statusBadge, { backgroundColor: STATUS_COLORS[act.status] + "22" }]}>
                    <Text style={[s.statusBadgeText, { color: STATUS_COLORS[act.status] }]}>
                      {act.status === "active" ? t.agents.statusActive : act.status === "busy" ? t.agents.statusBusy : act.status === "idle" ? t.agents.statusStandby : act.status === "offline" ? t.agents.statusOffline : t.agents.statusUnknown}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* ── Alle departementen ── */}
        {DEPARTMENT_ORDER.map(dept => {
          const meta = DEPARTMENTS.find(d => d.name === dept);
          const agents = TEAM.filter(a => a.department === dept);
          const colors = DEPT_COLORS[dept] ?? { bg: C.surface2, text: C.muted };
          const isAddOn = meta?.addOn;
          const isClassified = meta?.classified;
          const showNoAgents = agents.length === 0;

          return (
            <View key={dept} style={s.section}>
              <View style={s.deptHeader}>
                <Text style={[s.sectionTitle, isClassified && { color: C.red }]}>
                  {dept.toUpperCase()}{meta?.shortName ? `  ·  ${meta.shortName}` : ""}
                </Text>
                {isAddOn && (
                  <View style={s.addOnBadge}>
                    <Text style={s.addOnText}>ADD-ON</Text>
                  </View>
                )}
                {isClassified && (
                  <View style={s.classifiedBadge}>
                    <Text style={s.classifiedText}>CLASSIFIED</Text>
                  </View>
                )}
              </View>
              <View style={[s.card, isClassified && s.cardClassified]}>
                {/* Afdelingen zonder agentlijst tonen een nette placeholder-rij */}
                {showNoAgents ? (
                  <View style={s.emptyRow}>
                    <View style={[s.agentAvatar, { backgroundColor: colors.bg }]}>
                      <Text style={[s.agentAvatarText, { color: colors.text }]}>
                        {meta?.shortName?.charAt(0) ?? "•"}
                      </Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={s.agentName}>
                        {copy.empty}
                      </Text>
                      <Text style={s.agentRole}>
                        {copy.emptySub}
                      </Text>
                    </View>
                  </View>
                ) : (
                  agents.map((agent, i) => {
                    const isHiggins = agent.name === "Higgins";
                    const identity = agentIdentity(agent);
                    const isExpanded = expandedAgent === identity;
                    const act = getActivity(agent);
                    return (
                      <Pressable
                        key={identity}
                        accessibilityRole="button"
                        accessibilityLabel={`${copy.details}: ${agent.name}, ${agent.department}`}
                        accessibilityState={{ expanded: isExpanded }}
                        style={({ pressed }) => [s.agentRow, i > 0 && s.rowBorder, pressed && { opacity: 0.75 }]}
                        onPress={() => handleAgentPress(identity)}
                      >
                        {isHiggins
                          ? <HigginsAvatar size={38} />
                          : (
                            <View style={[s.agentAvatar, { backgroundColor: colors.bg }]}>
                              <Text style={[s.agentAvatarText, { color: colors.text }]}>
                                {agentInitial(agent.name)}
                              </Text>
                            </View>
                          )
                        }
                        <View style={{ flex: 1 }}>
                          <Text style={s.agentName}>{agent.name}</Text>
                          <Text style={s.agentRole}>{agent.role}</Text>
                          {isExpanded && (
                            <View style={{ marginTop: 6, gap: 4 }}>
                              {(act.status !== "unknown" || !!act.task) && (
                                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                                  <View style={[s.statusDotSmall, { backgroundColor: STATUS_COLORS[act.status] }]} />
                                  <Text style={[s.agentTask, { color: STATUS_COLORS[act.status] }]}>{act.text}</Text>
                                </View>
                              )}
                              {!!agent.model && (
                                <Text style={s.agentMeta}>
                                  {agent.model}{agent.provider ? `  ·  ${agent.provider}` : ""}
                                </Text>
                              )}
                              {!!agent.reportsTo && (
                                <Text style={s.agentMeta}>{t.agents.reportsTo}: {agent.reportsTo}</Text>
                              )}
                              {!!agent.specialties?.length && (
                                <Text style={s.agentMeta} numberOfLines={2}>
                                  {agent.specialties.slice(0, 4).join(" · ")}
                                </Text>
                              )}
                            </View>
                          )}
                        </View>
                        <Text style={s.chevron}>{isExpanded ? "⌄" : "›"}</Text>
                      </Pressable>
                    );
                  })
                )}
              </View>
            </View>
          );
        })}
      </ScrollView>
      </AppBackground>
    </ScreenContainer>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────
const s = StyleSheet.create({
  header: { paddingHorizontal: 20, paddingTop: 20, paddingBottom: 16, flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between" },
  headerLabel: { fontSize: 10, color: C.muted, fontFamily: FONT, letterSpacing: 2, textTransform: "uppercase" },
  headerTitle: { fontSize: 28, fontWeight: "800", color: C.text, fontFamily: FONT_BOLD, letterSpacing: -0.5, marginTop: 4 },
  headerSub: { fontSize: 13, color: C.cyan, fontFamily: FONT, marginTop: 4, letterSpacing: 0.5 },
  sourceRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4, minHeight: 44, paddingVertical: 6 },
  sourceDot: { width: 6, height: 6, borderRadius: 3 },
  sourceText: { fontSize: 12, lineHeight: 18, color: "#A9B2BE", fontFamily: FONT, flexShrink: 1 },

  section: { paddingHorizontal: 16, marginBottom: 20 },
  deptHeader: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 10 },
  sectionTitle: { fontSize: 11, lineHeight: 17, fontWeight: "700", color: "#A9B2BE", fontFamily: FONT_BOLD, textTransform: "uppercase", letterSpacing: 1, flexShrink: 1 },
  addOnBadge: { backgroundColor: C.amberDim, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, borderWidth: 1, borderColor: C.amber + "44" },
  addOnText: { fontSize: 9, color: C.amber, fontWeight: "700", fontFamily: FONT_BOLD, letterSpacing: 1 },
  classifiedBadge: { backgroundColor: "rgba(239,68,68,0.12)", paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, borderWidth: 1, borderColor: "rgba(255,107,107,0.45)" },
  classifiedText: { fontSize: 9, color: C.red, fontWeight: "700", fontFamily: FONT_BOLD, letterSpacing: 1 },

  card: {
    backgroundColor: "rgba(0,212,212,0.05)",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(0,212,212,0.22)",
    overflow: "hidden",
    shadowColor: "#00D4D4",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.15,
    shadowRadius: 12,
  },
  cardClassified: {
    backgroundColor: "rgba(239,68,68,0.04)",
    borderColor: "rgba(255,107,107,0.25)",
    shadowColor: "#FF6B6B",
  },
  rowBorder: { borderTopWidth: 1, borderTopColor: "rgba(0,212,212,0.12)" },

  // Pulse rijen (actief nu)
  pulseRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusDotSmall: { width: 6, height: 6, borderRadius: 3 },
  agentTask: { fontSize: 12, lineHeight: 18, color: "#A9B2BE", fontFamily: FONT, marginTop: 2 },
  agentMeta: { fontSize: 10, color: C.muted, fontFamily: FONT },
  statusBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 10 },
  statusBadgeText: { fontSize: 11, fontWeight: "700", fontFamily: FONT_BOLD },

  // Agent rijen (departement overzicht)
  agentRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  emptyRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
  agentAvatar: { width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center" },
  agentAvatarText: { fontSize: 15, fontWeight: "800", fontFamily: FONT_BOLD },
  agentName: { fontSize: 14, fontWeight: "700", color: C.text, fontFamily: FONT_BOLD },
  agentRole: { fontSize: 12, lineHeight: 18, color: "#A9B2BE", fontFamily: FONT, marginTop: 2 },
  chevron: { fontSize: 18, color: C.muted, marginLeft: 4 },
});
