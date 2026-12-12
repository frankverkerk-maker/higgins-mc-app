import { ThemedView } from "@/components/themed-view";
import * as Auth from "@/lib/_core/auth";
import { completeNativeOAuth } from "@/lib/oauth-transaction";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Platform, Pressable, Text } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useLanguage } from "@/lib/language-provider";

type CallbackParams = { code?: unknown; state?: unknown; error?: unknown; sessionToken?: unknown; user?: unknown };
export function callbackFailure(params: CallbackParams): "provider" | "invalid" | "unbound" {
  // Never echo upstream error strings: these may contain credentials or PII.
  if (params.error !== undefined) return "provider";
  if (Object.values(params).some(value => value !== undefined && typeof value !== "string")) return "invalid";
  return "unbound";
}

export default function OAuthCallback() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const { language } = useLanguage();
  const [pending, setPending] = useState(false);
  const failure = callbackFailure(params);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    if (Platform.OS === "web" || failure === "provider" || failure === "invalid") {
      // Web login is completed only by the cookie-bound Express callback.
      // A query token/user is never accepted as evidence of authentication.
      Auth.invalidateAuthState();
      void Promise.allSettled([Auth.removeSessionToken(), Auth.clearUserInfo()]);
      return () => { active = false; controller.abort(); };
    }
    setPending(true);
    void completeNativeOAuth(params, controller.signal).then(() => {
      if (active && !controller.signal.aborted) router.replace("/(tabs)");
    }).catch(() => {
      if (active) setPending(false);
    });
    return () => { active = false; controller.abort(); };
    // Only a new callback value may initiate work; never trust query identities.
  }, [params.code, params.state, params.error, params.sessionToken, params.user]);

  const title = pending
    ? (language === "de" ? "Anmeldung prüfen" : language === "en" ? "Checking sign-in" : "Aanmelding controleren")
    : (language === "de" ? "Anmeldung nicht abgeschlossen" : language === "en" ? "Sign-in not completed" : "Aanmelding niet voltooid");
  const explanation = pending
    ? (language === "de" ? "Die einmalige Kontotransaktion wird geprüft." : language === "en" ? "Verifying the one-time account transaction." : "De eenmalige accounttransactie wordt gecontroleerd.")
    : failure === "provider"
      ? (language === "de" ? "Der Anmeldedienst hat einen Fehler gemeldet. Keine neue Anmeldung bestätigt." : language === "en" ? "The sign-in service reported an error. No new sign-in was confirmed." : "De aanmelddienst meldde een fout. Er is geen nieuwe aanmelding bevestigd.")
      : (language === "de" ? "Diese Rückkehr ist nicht an eine nachgewiesene einmalige Anmeldetransaktion gebunden. Die Anmeldung bleibt gesperrt. Persönlicher MC-Zugriff erfordert zusätzlich die bestehende Passkey-Sitzung." : language === "en" ? "This return is not bound to a verified single-use sign-in transaction. Sign-in remains blocked. Personal MC access also requires the existing passkey session." : "Deze terugkeer is niet aan een bewezen eenmalige aanmeldtransactie gebonden. Aanmelden blijft geblokkeerd. Persoonlijke MC-toegang vereist daarnaast de bestaande passkeysessie.");

  return (
    <SafeAreaView className="flex-1" edges={["top", "bottom", "left", "right"]}>
      <ThemedView className="flex-1 items-center justify-center gap-4 p-5">
        <Text className="mb-2 text-xl font-bold leading-7 text-error">{title}</Text>
        <Text className="text-base leading-6 text-center text-foreground">{explanation}</Text>
        <Pressable onPress={() => router.replace("/onboarding")} accessibilityRole="button" style={{ padding: 16 }}>
          <Text className="text-base text-primary">{language === "de" ? "Zurück" : language === "en" ? "Back" : "Terug"}</Text>
        </Pressable>
      </ThemedView>
    </SafeAreaView>
  );
}
