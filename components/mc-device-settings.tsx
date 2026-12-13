import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Linking, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import * as Auth from "@/lib/_core/auth";
import { mcDeviceSessions } from "@/lib/mc-device-session-runtime";
import { CC_RETURN_ORIGIN, McReturnController, webReturnBrowser, type ReturnError, type ReturnState } from "@/lib/mc-return-client";
import type { Language } from "@/lib/i18n";

export function McDeviceSettings({ language }: { language: Language }) {
  const queryClient = useQueryClient();
  const controller = useRef<McReturnController | null>(null);
  const sequence = useRef(0);
  const [state, setState] = useState<ReturnState>("idle");
  const [error, setError] = useState<ReturnError>();
  const [connected, setConnected] = useState(false);
  const text = (nl: string, de: string, en: string) => language === "de" ? de : language === "en" ? en : nl;
  const publicWeb = Platform.OS === "web" && typeof window !== "undefined" && window.location.origin === CC_RETURN_ORIGIN;
  const busy = ["opening", "waiting", "exchanging"].includes(state);
  useEffect(() => {
    let mounted = true;
    const check = sequence.current;
    void mcDeviceSessions.session().then(() => {
      if (mounted && check === sequence.current) setConnected(true);
    }).catch(() => { if (mounted && check === sequence.current) setConnected(false); });
    if (Platform.OS === "web" && typeof window !== "undefined") {
      controller.current = new McReturnController({ browser: webReturnBrowser(), sessions: mcDeviceSessions, getAuthGeneration: Auth.getAuthGeneration, fetch: (...args) => fetch(...args), onState: (next, failure) => {
        if (!mounted) return;
        setState(next); setError(failure);
        if (next === "connected") {
          setConnected(true);
          // Drop previous-owner query results; no external task is cancelled here.
          void queryClient.cancelQueries().then(() => { if (mounted) queryClient.clear(); }).catch(() => {});
        }
      } });
    }
    const unsubscribe = Auth.subscribeAuthChanges(() => {
      ++sequence.current;
      controller.current?.cancel();
      if (mounted) { setConnected(false); setState("idle"); setError(undefined); }
    });
    return () => { mounted = false; ++sequence.current; unsubscribe(); controller.current?.dispose(); controller.current = null; };
  }, [queryClient]);
  const start = () => { ++sequence.current; setError(undefined); void controller.current?.start(); };
  const status = state === "opening" ? text("Aanmelding openen…", "Anmeldung öffnen…", "Opening sign-in…")
    : state === "waiting" ? text("Bevestig je passkey in het aanmeldvenster.", "Passkey im Anmeldefenster bestätigen.", "Confirm your passkey in the sign-in window.")
    : state === "exchanging" ? text("Apparaatsessie veilig controleren…", "Gerätesitzung sicher prüfen…", "Verifying the device session…")
    : connected ? text("MC-apparaatsessie geverifieerd", "MC-Gerätesitzung verifiziert", "MC device session verified")
    : text("Nog geen geverifieerde MC-apparaatsessie", "Noch keine verifizierte MC-Gerätesitzung", "No verified MC device session yet");
  const failure = error === "EXCHANGE_UNCONFIRMED" ? text("De uitwisseling is niet bevestigd. Ze wordt niet automatisch herhaald. Start een nieuwe aanmelding.", "Der Austausch ist nicht bestätigt und wird nicht automatisch wiederholt. Neue Anmeldung starten.", "The exchange is unconfirmed and will not be retried automatically. Start a new sign-in.")
    : error === "POPUP_BLOCKED" ? text("Het aanmeldvenster kon niet worden geopend. Probeer opnieuw via deze knop.", "Das Anmeldefenster konnte nicht geöffnet werden. Über diese Schaltfläche erneut versuchen.", "The sign-in window could not open. Try again using this button.")
    : error === "WINDOW_DISCONNECTED" ? text("Het aanmeldvenster is gesloten of losgekoppeld. Start de aanmelding opnieuw; er zijn geen gegevens overgedragen.", "Das Anmeldefenster wurde geschlossen oder getrennt. Anmeldung neu starten; es wurden keine Daten übertragen.", "The sign-in window closed or disconnected. Start again; no data was transferred.")
    : error === "RETURN_EXPIRED" ? text("De beveiligde aanvraag is verlopen. Start een nieuwe aanmelding.", "Die sichere Anfrage ist abgelaufen. Neue Anmeldung starten.", "The secure request expired. Start a new sign-in.")
    : error ? text("Aanmelding niet bevestigd. Start een nieuwe beveiligde aanmelding.", "Anmeldung nicht bestätigt. Eine neue sichere Anmeldung starten.", "Sign-in was not confirmed. Start a new secure sign-in.") : undefined;
  return <View style={styles.card}>
    <Text style={styles.title}>{text("Persoonlijke MC-aanmelding", "Persönliche MC-Anmeldung", "Personal MC sign-in")}</Text>
    <Text style={[styles.status, connected && { color: "#00D4A0" }]}>{status}</Text>
    <Text style={styles.detail}>{text("Via je bestaande MC-account en passkey. Je appaccount en lokale naam geven geen MC-opdrachtrechten.", "Über Ihr bestehendes MC-Konto und den Passkey. App-Konto und lokaler Name erteilen keine MC-Auftragsrechte.", "Uses your existing MC account and passkey. Your app account and local name do not grant MC command permissions.")}</Text>
    {!publicWeb && <Text style={styles.detail}>{text("Deze koppeling gebeurt in het gepubliceerde web Command Center; native koppeling is nog niet bevestigd.", "Diese Verknüpfung erfolgt im veröffentlichten Web Command Center; native Verknüpfung ist noch nicht bestätigt.", "Pairing uses the published web Command Center; native pairing is not yet verified.")}</Text>}
    {failure && <Text accessibilityRole="alert" style={styles.error}>{failure}</Text>}
    <View style={styles.actions}>
      {publicWeb ? <Pressable disabled={busy} accessibilityRole="button" accessibilityLabel={text("MC veilig koppelen", "MC sicher verbinden", "Securely connect MC")} onPress={start} style={({ pressed }) => [styles.button, (pressed || busy) && { opacity: 0.65 }]}>
        {busy && <ActivityIndicator size="small" color="#0A0C0E" />}
        <Text style={styles.buttonText}>{connected ? text("Opnieuw bevestigen", "Erneut bestätigen", "Confirm again") : text("MC veilig koppelen", "MC sicher verbinden", "Securely connect MC")}</Text>
      </Pressable> : <Pressable accessibilityRole="button" onPress={() => { void Linking.openURL(`${CC_RETURN_ORIGIN}/settings`).catch(() => setError("RETURN_FAILED")); }} style={styles.button}>
        <Text style={styles.buttonText}>{text("Open web Command Center", "Web Command Center öffnen", "Open web Command Center")}</Text>
      </Pressable>}
      {busy && <Pressable accessibilityRole="button" onPress={() => controller.current?.cancel()} style={styles.cancel}><Text style={styles.detail}>{text("Annuleren", "Abbrechen", "Cancel")}</Text></Pressable>}
    </View>
  </View>;
}
const styles = StyleSheet.create({
  card: { marginHorizontal: 20, marginBottom: 24, padding: 16, backgroundColor: "#111418", borderRadius: 14, borderWidth: 1, borderColor: "#1E2530", gap: 10 },
  title: { fontSize: 15, fontWeight: "700", color: "#E8EDF2" },
  status: { fontSize: 13, color: "#9CA3AF" },
  detail: { fontSize: 12, lineHeight: 18, color: "#9CA3AF", flexShrink: 1 },
  error: { fontSize: 12, lineHeight: 18, color: "#F87171" },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  button: { minHeight: 44, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 10, backgroundColor: "#00D4D4", flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 },
  buttonText: { fontSize: 13, fontWeight: "700", color: "#0A0C0E", flexShrink: 1 },
  cancel: { minHeight: 44, justifyContent: "center", paddingHorizontal: 12 },
});
