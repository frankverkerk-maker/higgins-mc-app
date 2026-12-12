import { Pressable, Text, View } from "react-native";
import { commandStatusText, type CommandRecord } from "../lib/command-task-client";

type Props = {
  record: Pick<CommandRecord, "state" | "failure">;
  language?: string;
  onReconnect?: () => void;
};
export function CommandTaskStatus({ record, language = "nl", onReconnect }: Props) {
  const retry = (record.state === "blocked" && record.failure !== "receipt_unknown") || record.state === "queued";
  return (
    <View accessibilityLiveRegion="polite" style={{ marginTop: 8 }}>
      <Text style={{ fontSize: 12, lineHeight: 18, color: record.failure ? "#FF4D6A" : "#00D4D4" }}>
        {commandStatusText(record, language)}
      </Text>
      {retry && onReconnect && (
        <Pressable accessibilityRole="button" accessibilityLabel={language === "de" ? "Dieselbe Anfrage wiederverbinden" : language === "en" ? "Reconnect the same request" : "Dezelfde aanvraag herverbinden"}
          onPress={onReconnect} style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: 8, alignSelf: "flex-start" }}>
          <Text style={{ color: "#00D4D4", fontSize: 13 }}>{language === "de" ? "Wiederverbinden" : language === "en" ? "Reconnect" : "Herverbinden"}</Text>
        </Pressable>
      )}
    </View>
  );
}
