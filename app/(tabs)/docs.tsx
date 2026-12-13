import React, { useState, useCallback, useEffect, useMemo, useRef } from "react";
import {
  View, Text, FlatList, Pressable, StyleSheet, Platform, ActivityIndicator,
  Alert, Linking, RefreshControl, TextInput, AppState,
} from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Haptics from "expo-haptics";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system/legacy";
import { useFocusEffect, useRouter } from "expo-router";
import { ScreenContainer } from "@/components/screen-container";
import { AppBackground } from "@/components/app-background";
import { trpc } from "@/lib/trpc";
import { useLanguage } from "@/lib/language-provider";
import { commandSession } from "@/lib/command-task-runtime";
import { getAuthGeneration, subscribeAuthChanges } from "@/lib/_core/auth";
import {
  DocumentLibrary, DocumentUploader, documentOpenUrl, documentCopy,
  documentFailureText, type DocEntry,
} from "@/lib/document-library";

const C = {
  bg: "#0A0C0E", surface: "#111418", border: "#1E2530", cyan: "#00D4D4",
  cyanDim: "rgba(0,212,212,0.12)", text: "#E8EDF2", muted: "#5A6472",
  inputBg: "#161B21", inputBorder: "#252D38",
};
const FONT = Platform.OS === "ios" ? "Avenir" : undefined;
const FONT_BOLD = Platform.OS === "ios" ? "Avenir-Heavy" : undefined;

export default function DocsScreen() {
  const { language } = useLanguage();
  const copy = (nl: string, de: string, en: string) => documentCopy(language, nl, de, en);
  const router = useRouter();
  const [authEpoch, setAuthEpoch] = useState(getAuthGeneration);
  const sessionForEpoch = useCallback(async () => {
    const session = await commandSession();
    if (authEpoch !== getAuthGeneration()) throw new Error("MC_DEVICE_SESSION_REQUIRED");
    return session;
  }, [authEpoch]);
  const library = useMemo(() => new DocumentLibrary(AsyncStorage, sessionForEpoch), [sessionForEpoch]);
  const uploader = useMemo(() => new DocumentUploader(library, sessionForEpoch), [library, sessionForEpoch]);
  const [docs, setDocs] = useState<DocEntry[]>([]);
  const [owner, setOwner] = useState<string>();
  const ownerRef = useRef<string | undefined>(undefined);
  const active = useRef(false);
  const generation = useRef(0);
  const revision = useRef(0);
  const uploadLock = useRef(false);
  const [isUploading, setIsUploading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [legacyAvailable, setLegacyAvailable] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const uploadPdfMutation = trpc.higgins.uploadPdf.useMutation({ retry: false });

  const clear = useCallback(() => {
    ownerRef.current = undefined;
    setOwner(undefined); setDocs([]); setLegacyAvailable(false); setSearchQuery("");
  }, []);
  useEffect(() => subscribeAuthChanges(() => {
    generation.current++; clear(); setRefreshing(false); setError("");
    setAuthEpoch(getAuthGeneration());
  }), [clear]);
  const refresh = useCallback(async () => {
    const ticket = ++generation.current;
    const startingRevision = revision.current;
    if (!active.current) return;
    setRefreshing(true);
    try {
      const { owner: current } = await sessionForEpoch();
      if (!active.current || ticket !== generation.current) return;
      if (ownerRef.current !== current) { clear(); ownerRef.current = current; }
      const next = await library.load(current);
      const legacy = await library.legacyAvailable(current);
      if ((await sessionForEpoch()).owner !== current) throw new Error("MC_DEVICE_SESSION_REQUIRED");
      if (!active.current || ticket !== generation.current) return;
      ownerRef.current = current; setOwner(current);
      if (revision.current === startingRevision) setDocs(next);
      setLegacyAvailable(legacy); setError("");
    } catch (failure) {
      if (active.current && ticket === generation.current) { clear(); setError(documentFailureText(failure, language)); }
    } finally { if (active.current && ticket === generation.current) setRefreshing(false); }
  }, [clear, language, library, sessionForEpoch]);

  useFocusEffect(useCallback(() => {
    active.current = true; clear(); void refresh();
    return () => { active.current = false; generation.current++; clear(); };
  }, [clear, refresh]));
  // Session validation only: no cloud polling, tasks, provider or extra auth flow.
  useEffect(() => {
    const verify = async () => {
      if (!active.current) return;
      const ticket = generation.current;
      try {
        const session = await commandSession();
        if (!active.current || ticket !== generation.current) return;
        if (session.owner !== ownerRef.current) { clear(); void refresh(); }
      } catch (failure) {
        if (active.current && ticket === generation.current) { generation.current++; clear(); setRefreshing(false); setError(documentFailureText(failure, language)); }
      }
    };
    const timer = setInterval(() => { void verify(); }, 1000);
    const subscription = AppState.addEventListener("change", state => {
      if (state === "active") { clear(); void refresh(); }
      else { generation.current++; clear(); }
    });
    if (Platform.OS === "web" && typeof window !== "undefined") {
      window.addEventListener("focus", verify);
      window.addEventListener("storage", verify);
    }
    return () => {
      clearInterval(timer); subscription.remove();
      if (Platform.OS === "web" && typeof window !== "undefined") {
        window.removeEventListener("focus", verify); window.removeEventListener("storage", verify);
      }
    };
  }, [clear, language, refresh]);

  const stillOwner = useCallback(async (expected: string) => {
    if (!active.current || ownerRef.current !== expected || (await sessionForEpoch()).owner !== expected) {
      throw new Error("MC_DEVICE_SESSION_REQUIRED");
    }
  }, [sessionForEpoch]);
  const showFailure = (failure: unknown) => {
    if (active.current) setError(documentFailureText(failure, language));
  };
  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return docs.filter(d => !q || `${d.fileName} ${d.higginsResponse} ${d.assignedAgent ?? ""}`.toLowerCase().includes(q));
  }, [docs, searchQuery]);

  const handleUpload = async () => {
    if (!owner || uploadLock.current) return;
    const expected = owner;
    uploadLock.current = true; setIsUploading(true); setError("");
    try {
      await stillOwner(expected);
      if (Platform.OS !== "web") void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      await uploader.run({
        owner: expected, language,
        pick: () => DocumentPicker.getDocumentAsync({ type: "application/pdf", copyToCacheDirectory: true, multiple: true }),
        reader: {
          platform: Platform.OS,
          readNative: uri => FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 }),
        },
        upload: async input => { await stillOwner(expected); return uploadPdfMutation.mutateAsync(input); },
        onSaved: next => { if (active.current && ownerRef.current === expected) { revision.current++; setDocs(next); } },
        onFailure: (name, failure) => {
          if (active.current && ownerRef.current === expected) setError(previous => `${previous ? previous + "\n" : ""}${name}: ${documentFailureText(failure, language)}`);
        },
      });
    } catch (failure) { if (ownerRef.current === expected) showFailure(failure); }
    finally { uploadLock.current = false; setIsUploading(false); }
  };

  const confirmLocal = (title: string, message: string, action: () => Promise<void>) => {
    const run = () => { void action().catch(showFailure); };
    if (Platform.OS === "web") {
      if (typeof window !== "undefined" && window.confirm(`${title}\n\n${message}`)) run();
    } else Alert.alert(title, message, [
      { text: copy("Annuleren", "Abbrechen", "Cancel"), style: "cancel" },
      { text: copy("Bevestigen", "Bestätigen", "Confirm"), onPress: run },
    ]);
  };
  const handleDelete = (doc: DocEntry) => {
    if (!owner) return;
    const expected = owner;
    confirmLocal(copy("Lokaal verbergen", "Lokal ausblenden", "Hide locally"),
      copy("Alleen uit deze bibliotheek verbergen. Bestand en cloudtaak blijven bestaan.", "Nur in dieser Bibliothek ausblenden. Datei und Cloud-Aufgabe bleiben bestehen.", "Hide from this library only. File and cloud task remain unchanged."), async () => {
        await stillOwner(expected);
        const next = await library.hide(expected, doc.id);
        await stillOwner(expected); revision.current++; setDocs(next);
      });
  };
  const adoptLegacy = () => {
    if (!owner) return;
    const expected = owner;
    confirmLocal(copy("Oude lokale documenten overnemen", "Alte lokale Dokumente übernehmen", "Adopt old local documents"),
      copy("Koppel deze niet-toegewezen lokale bibliotheek aan uw huidige MC-eigenaar. De bron blijft bewaard.", "Diese nicht zugeordnete lokale Bibliothek mit Ihrem aktuellen MC-Eigentümer verknüpfen. Die Quelle bleibt erhalten.", "Bind this unassigned local library to your current MC owner. The source is preserved."), async () => {
        await stillOwner(expected); const next = await library.adoptLegacy(expected);
        await stillOwner(expected); revision.current++; setDocs(next); setLegacyAvailable(false);
      });
  };
  const openDocument = async (doc: DocEntry) => {
    if (!owner) return;
    try {
      await stillOwner(owner);
      const url = documentOpenUrl(doc.url);
      if (!url) throw new Error("DOWNLOAD_UNAVAILABLE");
      await Linking.openURL(url);
    } catch (failure) { setError(copy("PDF niet te openen. Geen bevestigde openbare download beschikbaar, of openen is mislukt.", "PDF kann nicht geöffnet werden. Kein bestätigter öffentlicher Download verfügbar oder Öffnen fehlgeschlagen.", "Cannot open PDF. No confirmed public download is available, or opening failed.")); }
  };
  const openDetail = async (doc: DocEntry) => {
    if (!owner) return;
    try { await stillOwner(owner); router.push({ pathname: "/(tabs)/doc-detail", params: { docId: doc.id } }); }
    catch (failure) { showFailure(failure); }
  };
  const locale = language === "de" ? "de-DE" : language === "en" ? "en-GB" : "nl-NL";
  const formatSize = (bytes?: number) => !bytes ? "" : bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  const analysisLabel = copy("Bekijk analyse", "Analyse ansehen", "View analysis");
  const hideLabel = copy("Lokaal verbergen", "Lokal ausblenden", "Hide locally");
  const renderDoc = ({ item }: { item: DocEntry }) => (
    <View style={styles.card}>
      <View style={styles.cardHeader}>
        <View style={styles.docIconWrap}><Text style={styles.docIcon}>📄</Text></View>
        <View style={{ flex: 1 }}>
          <Text style={styles.docName} numberOfLines={2}>{item.fileName}</Text>
          <Text style={styles.docMeta}>PDF{item.pageCount ? ` · ${item.pageCount} p.` : ""}{item.sizeBytes ? ` · ${formatSize(item.sizeBytes)}` : ""} · {new Date(item.uploadedAt).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" })}</Text>
        </View>
        <Pressable accessibilityRole="button" accessibilityLabel={`${hideLabel}: ${item.fileName}`} style={styles.deleteBtn} onPress={() => handleDelete(item)}><Text style={styles.deleteBtnText}>✕</Text></Pressable>
      </View>
      {!!item.higginsResponse && <Text style={styles.docCaption} numberOfLines={4}>{item.higginsResponse}</Text>}
      {!!item.assignedAgent && <View style={styles.agentBadge}><Text style={styles.agentBadgeText}>{item.assignedAgent}</Text></View>}
      <Text style={styles.docCaption}>{item.pendingDocDelegation
        ? copy("Opgeslagen; bevestiging vereist. Niet gedelegeerd.", "Gespeichert; Bestätigung erforderlich. Nicht delegiert.", "Saved; confirmation required. Not delegated.")
        : item.delegationTaskId ? copy("Taak ontvangen; voltooiing niet bevestigd.", "Aufgabe empfangen; Abschluss nicht bestätigt.", "Task received; completion not confirmed.")
        : item.analysisTaskId ? copy("Analysemetadata bijgewerkt vanuit chat.", "Analysemetadaten aus dem Chat aktualisiert.", "Analysis metadata updated from chat.")
        : copy("Lokaal opgeslagen; geen delegatie bevestigd.", "Lokal gespeichert; keine Delegation bestätigt.", "Saved locally; no delegation confirmed.")}</Text>
      <View style={styles.cardActions}>
        <Pressable accessibilityRole="button" accessibilityLabel={`${analysisLabel}: ${item.fileName}`} style={styles.analysisBtn} onPress={() => { void openDetail(item); }}><Text style={styles.analysisBtnText}>{analysisLabel} →</Text></Pressable>
        {documentOpenUrl(item.url) && <Pressable accessibilityRole="button" style={styles.openBtn} onPress={() => { void openDocument(item); }}><Text style={styles.openBtnText}>{copy("Openen", "Öffnen", "Open")} ↓</Text></Pressable>}
      </View>
    </View>
  );
  return (
    <AppBackground><ScreenContainer containerClassName="bg-transparent" safeAreaClassName="bg-transparent">
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.headerTitle}>{copy("Documenten", "Dokumente", "Documents")}</Text>
          <Text style={styles.headerSub}>{filteredDocs.length}{searchQuery.trim() ? ` / ${docs.length}` : ""} {filteredDocs.length === 1 ? copy("document", "Dokument", "document") : copy("documenten", "Dokumente", "documents")}</Text>
        </View>
        <Pressable accessibilityRole="button" style={[styles.uploadBtn, (!owner || isUploading) && { opacity: 0.5 }]} onPress={handleUpload} disabled={!owner || isUploading}>
          {isUploading ? <ActivityIndicator size="small" color={C.bg} /> : <Text style={styles.uploadBtnText}>+ Upload</Text>}
        </Pressable>
      </View>
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      {!!owner && legacyAvailable && <Pressable accessibilityRole="button" style={styles.notice} onPress={adoptLegacy}><Text style={{ color: C.cyan }}>{copy("Oude lokale bibliotheek expliciet overnemen", "Alte lokale Bibliothek ausdrücklich übernehmen", "Explicitly adopt old local library")}</Text></Pressable>}
      <View style={styles.searchBar}>
        <TextInput accessibilityLabel={copy("Documenten zoeken", "Dokumente suchen", "Search documents")} style={styles.searchInput} placeholder={copy("Zoek op naam, inhoud of teamlid…", "Name, Inhalt oder Teammitglied suchen…", "Search name, content or team member…")} placeholderTextColor={C.muted} value={searchQuery} onChangeText={setSearchQuery} returnKeyType="search" autoCapitalize="none" autoCorrect={false} />
        {!!searchQuery && <Pressable accessibilityRole="button" accessibilityLabel={copy("Zoekveld wissen", "Suche leeren", "Clear search")} style={styles.clearBtn} onPress={() => setSearchQuery("")}><Text style={styles.clearBtnText}>✕</Text></Pressable>}
      </View>
      <Pressable accessibilityRole="button" style={styles.notice} disabled={refreshing} onPress={() => { void refresh(); }}><Text style={{ color: C.cyan }}>{refreshing ? copy("Laden…", "Laden…", "Loading…") : copy("Verversen", "Aktualisieren", "Refresh")}</Text></Pressable>
      <FlatList data={owner ? filteredDocs : []} keyExtractor={item => item.id} renderItem={renderDoc} contentContainerStyle={{ padding: 16, paddingBottom: 32, flexGrow: 1 }} showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={C.cyan} />}
        ListEmptyComponent={<View style={styles.emptyState}><Text style={styles.emptyTitle}>{!owner ? copy("MC-aanmelding vereist", "MC-Anmeldung erforderlich", "MC sign-in required") : docs.length ? copy("Geen resultaten", "Keine Ergebnisse", "No results") : copy("Geen documenten", "Keine Dokumente", "No documents")}</Text><Text style={styles.emptySubtitle}>{copy("Uw bibliotheek is lokaal en eigenaargebonden. Upload een PDF of ververs om PDF’s uit uw chat over te nemen.", "Ihre Bibliothek ist lokal und eigentümergebunden. PDF hochladen oder aktualisieren, um Chat-PDFs zu übernehmen.", "Your library is local and owner-bound. Upload a PDF or refresh to import PDFs from your chat.")}</Text></View>} />
    </ScreenContainer></AppBackground>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: C.border },
  headerTitle: { fontSize: 22, fontWeight: "700", color: C.text, fontFamily: FONT_BOLD },
  headerSub: { fontSize: 12, color: C.muted, fontFamily: FONT, marginTop: 2 },
  uploadBtn: { paddingHorizontal: 16, paddingVertical: 8, backgroundColor: C.cyan, borderRadius: 20, alignItems: "center", justifyContent: "center", minWidth: 80, minHeight: 44 },
  uploadBtnText: { fontSize: 13, fontWeight: "700", color: C.bg, fontFamily: FONT_BOLD },
  searchBar: { flexDirection: "row", alignItems: "center", marginHorizontal: 16, marginTop: 12, marginBottom: 4, paddingHorizontal: 12, paddingVertical: 4, backgroundColor: C.inputBg, borderRadius: 12, borderWidth: 1, borderColor: C.inputBorder, gap: 8 },
  searchInput: { flex: 1, minHeight: 44, fontSize: 14, color: C.text, fontFamily: FONT, paddingVertical: 0 },
  clearBtn: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  clearBtnText: { fontSize: 14, color: C.text, fontWeight: "700" },
  card: { backgroundColor: "#FFFFFF", borderRadius: 12, padding: 14, marginBottom: 12, borderWidth: 1, borderColor: "#E5E7EB", shadowColor: "#000", shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.06, shadowRadius: 4, elevation: 2 },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 8 },
  docIconWrap: { width: 36, height: 36, borderRadius: 8, backgroundColor: "#EFF6FF", alignItems: "center", justifyContent: "center" },
  docIcon: { fontSize: 18 },
  docName: { fontSize: 14, fontWeight: "700", color: "#111111", fontFamily: FONT_BOLD },
  docMeta: { fontSize: 11, color: "#666666", fontFamily: FONT, marginTop: 1 },
  deleteBtn: { width: 44, height: 44, borderRadius: 22, backgroundColor: "#FEF2F2", alignItems: "center", justifyContent: "center" },
  deleteBtnText: { fontSize: 13, color: "#DC2626", fontWeight: "700" },
  docCaption: { fontSize: 12, color: "#555555", fontFamily: FONT, lineHeight: 18, marginBottom: 8 },
  agentBadge: { alignSelf: "flex-start", paddingHorizontal: 10, paddingVertical: 4, backgroundColor: "#F0FDF4", borderRadius: 6, borderWidth: 1, borderColor: "#BBF7D0", marginBottom: 10 },
  agentBadgeText: { fontSize: 11, color: "#15803D", fontWeight: "700", fontFamily: FONT_BOLD },
  cardActions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: 8 },
  analysisBtn: { paddingHorizontal: 12, paddingVertical: 7, minHeight: 44, backgroundColor: "#F0FDF4", borderRadius: 8, borderWidth: 1, borderColor: "#BBF7D0", alignItems: "center", justifyContent: "center" },
  analysisBtnText: { fontSize: 12, fontWeight: "700", color: "#15803D", fontFamily: FONT_BOLD },
  openBtn: { paddingHorizontal: 14, paddingVertical: 7, minHeight: 44, backgroundColor: "#0891b2", borderRadius: 8, alignItems: "center", justifyContent: "center" },
  openBtnText: { fontSize: 12, fontWeight: "700", color: "#FFFFFF", fontFamily: FONT_BOLD },
  emptyState: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 24, paddingBottom: 40 },
  emptyTitle: { fontSize: 18, fontWeight: "700", color: C.text, fontFamily: FONT_BOLD, marginBottom: 8 },
  emptySubtitle: { fontSize: 14, color: C.muted, fontFamily: FONT, textAlign: "center", lineHeight: 20 },
  error: { color: "#FCA5A5", paddingHorizontal: 16, paddingVertical: 10, fontFamily: FONT },
  notice: { paddingHorizontal: 16, paddingVertical: 10, minHeight: 44, justifyContent: "center" },
});
