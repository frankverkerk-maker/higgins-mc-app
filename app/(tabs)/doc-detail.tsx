import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { View, Text, ScrollView, StyleSheet, Platform, Pressable, Linking, AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { ScreenContainer } from "@/components/screen-container";
import { AppBackground } from "@/components/app-background";
import { useLanguage } from "@/lib/language-provider";
import { commandSession } from "@/lib/command-task-runtime";
import { getAuthGeneration, subscribeAuthChanges } from "@/lib/_core/auth";
import { DocumentLibrary, documentCopy, documentFailureText, documentShareUrl, type DocEntry } from "@/lib/document-library";

const C = { bg: "#0A0C0E", surface: "#111418", border: "#1E2530", cyan: "#00D4D4", text: "#E8EDF2", muted: "#5A6472" };
const FONT = Platform.OS === "ios" ? "Avenir" : undefined;
const FONT_BOLD = Platform.OS === "ios" ? "Avenir-Heavy" : undefined;

export default function DocDetailScreen() {
  const router = useRouter();
  const { language, t } = useLanguage();
  // No content, filenames, owners or task URLs are accepted from a deep link.
  const { docId } = useLocalSearchParams<{ docId?: string | string[] }>();
  const copy = (nl: string, de: string, en: string) => documentCopy(language, nl, de, en);
  const [authEpoch, setAuthEpoch] = useState(getAuthGeneration);
  const sessionForEpoch = useCallback(async () => {
    const session = await commandSession();
    if (authEpoch !== getAuthGeneration()) throw new Error("MC_DEVICE_SESSION_REQUIRED");
    return session;
  }, [authEpoch]);
  const library = useMemo(() => new DocumentLibrary(AsyncStorage, sessionForEpoch), [sessionForEpoch]);
  const [record, setRecord] = useState<{ owner: string; doc: DocEntry }>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const active = useRef(false);
  const current = useRef<{ owner: string; doc: DocEntry } | undefined>(undefined);
  const clear = useCallback(() => { current.current = undefined; setRecord(undefined); }, []);
  useEffect(() => subscribeAuthChanges(() => {
    generation.current++; clear(); setLoading(false); setError("");
    setAuthEpoch(getAuthGeneration());
  }), [clear]);
  const load = useCallback(async () => {
    if (!active.current) return;
    const ticket = ++generation.current;
    clear(); setLoading(true); setError("");
    try {
      const { owner } = await sessionForEpoch();
      if (typeof docId !== "string" || !docId || docId.length > 512) throw new Error("DOC_NOT_FOUND");
      const docs = await library.load(owner, false);
      const doc = docs.find(item => item.id === docId);
      if (!doc) throw new Error("DOC_NOT_FOUND");
      if ((await sessionForEpoch()).owner !== owner) throw new Error("MC_DEVICE_SESSION_REQUIRED");
      if (!active.current || ticket !== generation.current) return;
      current.current = { owner, doc }; setRecord({ owner, doc });
    } catch (failure) {
      if (!active.current || ticket !== generation.current) return;
      clear();
      setError((failure as Error)?.message === "DOC_NOT_FOUND"
        ? documentCopy(language, "Document niet gevonden in uw bibliotheek.", "Dokument in Ihrer Bibliothek nicht gefunden.", "Document not found in your library.")
        : documentFailureText(failure, language));
    } finally { if (active.current && ticket === generation.current) setLoading(false); }
  }, [clear, docId, language, library, sessionForEpoch]);
  useFocusEffect(useCallback(() => {
    active.current = true; void load();
    return () => { active.current = false; generation.current++; clear(); };
  }, [clear, load]));
  useEffect(() => {
    const verify = async () => {
      if (!active.current) return;
      const expected = current.current;
      const ticket = generation.current;
      try {
        const session = await commandSession();
        if (active.current && ticket === generation.current && expected && session.owner !== expected.owner) { clear(); void load(); }
      } catch (failure) {
        if (active.current && ticket === generation.current) { generation.current++; clear(); setLoading(false); setError(documentFailureText(failure, language)); }
      }
    };
    const timer = setInterval(() => { void verify(); }, 1000);
    const subscription = AppState.addEventListener("change", state => {
      generation.current++; clear();
      if (state === "active") void load();
    });
    if (Platform.OS === "web" && typeof window !== "undefined") {
      window.addEventListener("focus", verify); window.addEventListener("storage", verify);
    }
    return () => {
      clearInterval(timer); subscription.remove();
      if (Platform.OS === "web" && typeof window !== "undefined") {
        window.removeEventListener("focus", verify); window.removeEventListener("storage", verify);
      }
    };
  }, [clear, language, load]);
  const openShare = async () => {
    const expected = current.current;
    if (!expected) return;
    try {
      if ((await sessionForEpoch()).owner !== expected.owner) throw new Error("MC_DEVICE_SESSION_REQUIRED");
      const docs = await library.load(expected.owner, false);
      const doc = docs.find(item => item.id === expected.doc.id);
      const url = documentShareUrl(doc?.shareUrl);
      if (!url || !active.current || current.current !== expected || (await sessionForEpoch()).owner !== expected.owner) throw new Error("SHARE_UNAVAILABLE");
      await Linking.openURL(url);
    } catch (failure) {
      setError(documentCopy(language, "Geen geldige gedeelde analyse beschikbaar, of openen is mislukt.", "Keine gültige freigegebene Analyse verfügbar oder Öffnen fehlgeschlagen.", "No valid shared analysis is available, or opening failed."));
    }
  };
  const back = () => { if (router.canGoBack()) router.back(); else router.replace("/(tabs)/docs"); };
  const doc = record?.doc;
  return (
    <AppBackground><ScreenContainer containerClassName="bg-transparent" safeAreaClassName="bg-transparent">
      <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 40 }}>
        <View style={s.header}>
          <Pressable accessibilityRole="button" accessibilityLabel={copy("Terug naar documenten", "Zurück zu Dokumenten", "Back to documents")} style={s.backBtn} onPress={back}><Text style={s.backBtnText}>{t.docDetail.back}</Text></Pressable>
          <Text style={s.headerTitle}>{t.docDetail.title}</Text>
        </View>
        {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
        {loading && <Text style={s.message}>{copy("Laden…", "Laden…", "Loading…")}</Text>}
        {!!doc && <>
          <View style={s.card}><Text style={s.fileName}>{doc.fileName}</Text><Text style={s.meta}>{t.docDetail.higginsAnalysis}</Text></View>
          <View style={s.section}>
            <Text style={s.sectionTitle}>{t.docDetail.analysis}</Text>
            <View style={s.analysisCard}><Text style={s.analysisText}>{doc.higginsResponse || t.docDetail.noAnalysis}</Text></View>
            {!!doc.assignedAgent && <Text style={s.message}>{doc.assignedAgent}</Text>}
            {!!(doc.analysisTaskId || doc.delegationTaskId) && <Text style={s.message}>{copy("Taakreferentie", "Aufgabenreferenz", "Task reference")}: {doc.analysisTaskId ?? doc.delegationTaskId}</Text>}
            {!!doc.pendingDocDelegation && <View style={s.analysisCard}>
              <Text style={s.analysisText}>{copy("Opgeslagen; niet gedelegeerd. Bevestiging vereist.", "Gespeichert; nicht delegiert. Bestätigung erforderlich.", "Saved; not delegated. Confirmation required.")}</Text>
              <Text style={s.analysisText}>{doc.pendingDocDelegation.targetAgent}</Text>
              <Text style={s.analysisText}>{doc.pendingDocDelegation.taskDescription}</Text>
            </View>}
          </View>
          {!!documentShareUrl(doc.shareUrl) && <View style={s.actions}><Pressable accessibilityRole="button" style={s.manusBtn} onPress={() => { void openShare(); }}><Text style={s.manusBtnText}>{t.docDetail.viewInManus}</Text></Pressable></View>}
        </>}
      </ScrollView>
    </ScreenContainer></AppBackground>
  );
}
const s = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", justifyContent: "space-between", paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.border },
  backBtn: { paddingHorizontal: 12, paddingVertical: 8, minHeight: 44, justifyContent: "center" },
  backBtnText: { fontSize: 14, color: C.cyan, fontWeight: "600", fontFamily: FONT },
  headerTitle: { fontSize: 18, fontWeight: "700", color: C.text, fontFamily: FONT_BOLD },
  card: { marginHorizontal: 16, marginTop: 16, paddingHorizontal: 16, paddingVertical: 12, backgroundColor: C.surface, borderRadius: 12, borderWidth: 1, borderColor: C.border },
  fileName: { fontSize: 16, fontWeight: "700", color: C.text, fontFamily: FONT_BOLD, marginBottom: 4 },
  meta: { fontSize: 12, color: C.muted, fontFamily: FONT },
  section: { marginHorizontal: 16, marginTop: 20 },
  sectionTitle: { fontSize: 14, fontWeight: "700", color: C.cyan, textTransform: "uppercase", letterSpacing: 0.5, fontFamily: FONT_BOLD, marginBottom: 12 },
  analysisCard: { paddingHorizontal: 16, paddingVertical: 14, backgroundColor: C.surface, borderRadius: 12, borderWidth: 1, borderColor: C.border },
  analysisText: { fontSize: 14, color: C.text, lineHeight: 20, fontFamily: FONT },
  message: { fontSize: 14, color: C.muted, padding: 16, fontFamily: FONT },
  error: { color: "#FCA5A5", padding: 16, fontFamily: FONT },
  actions: { marginHorizontal: 16, marginTop: 20, gap: 12 },
  manusBtn: { paddingHorizontal: 16, paddingVertical: 12, minHeight: 44, backgroundColor: C.cyan, borderRadius: 8, alignItems: "center" },
  manusBtnText: { fontSize: 14, fontWeight: "700", color: C.bg, fontFamily: FONT_BOLD },
});
