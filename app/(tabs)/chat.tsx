import { useState, useEffect, useRef, useCallback } from "react";
import {
  View,
  Text,
  TextInput,
  Pressable,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  ActivityIndicator,
  Animated,
  Modal,
  ScrollView,
  Linking,
  Alert,
  useWindowDimensions,
} from "react-native";
import { useSystemReducedMotion } from "@/hooks/use-system-reduced-motion";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Haptics from "expo-haptics";
import {
  useAudioRecorder,
  useAudioRecorderState,
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  createAudioPlayer,
} from "expo-audio";
import type { AudioPlayer } from "expo-audio";
import * as FileSystem from "expo-file-system/legacy";
import * as DocumentPicker from "expo-document-picker";
import { getApiBaseUrl } from "@/constants/oauth";
import { ScreenContainer } from "@/components/screen-container";
import { HigginsAvatar } from "@/components/higgins-avatar";
import { LanguageSwitcher } from "@/components/language-switcher";
import { AppBackground } from "@/components/app-background";
import { trpc } from "@/lib/trpc";
import { useLanguage } from "@/lib/language-provider";
import { useChatUnread } from "@/lib/chat-unread-provider";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import * as Notifications from "expo-notifications";
import { TypingDots } from "@/components/typing-dots";
import { VoiceWaveform } from "@/components/voice-waveform";
import { VoiceMemoCard } from "@/components/voice-memo-card";
import { DelegationTracker } from "@/components/delegation-tracker";
import { commandTasks, commandSession } from "@/lib/command-task-runtime";
import { classifyFailure, commandChatStorageKey, adoptLegacyChatHistory, CommandError } from "@/lib/command-task-client";
import { useCommandTasks } from "@/hooks/use-command-tasks";
import { CommandTaskStatus } from "@/components/command-task-status";
import { getQueue, dequeueMessage } from "@/lib/offline-queue";
import { readPickedFileBase64 } from "@/lib/picked-file";
import { getAuthGeneration, subscribeAuthChanges } from "@/lib/_core/auth";
import { mcDeviceSessions } from "@/lib/mc-device-session-runtime";
import { MAX_DOCUMENT_BYTES, documentOpenUrl, documentCopy, documentFailureText, documentRequiresSignIn, type DocEntry } from "@/lib/document-library";
import { chatPdfName, validateChatPdfBytes, parseChatDocumentResponse, chatDocumentFields } from "@/lib/chat-media-document";
import { runOwnerStorageOperation } from "@/lib/owner-storage-queue";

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
  userBubble: "#0D2A2A",
  userBorder: "rgba(0,212,212,0.3)",
  green:      "#00D4A0",
  red:        "#FF4D6A",
  redDim:     "rgba(255,77,106,0.15)",
  amber:      "#F5A623",
  pdfBg:      "#FFFFFF",
  pdfBorder:  "#E5E7EB",
};
const FONT      = Platform.OS === "ios" ? "Avenir" : undefined;
const FONT_BOLD = Platform.OS === "ios" ? "Avenir-Heavy" : undefined;

// ─── Agent statussen (eerlijk — gesimuleerd tot live backend) ─────────────────
// Agent statussen worden dynamisch bijgehouden — gestart als lege map,
// bijgewerkt wanneer Higgins een agent activeert via de Manus API.
type AgentStatus = { status: "active" | "idle" | "busy"; task: string; taskId?: string };

// ─── Berichttypen ─────────────────────────────────────────────────────────────
type MessageType = "text" | "pdf" | "voiceMemo";

type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: Date;
  requestId?: string;
  type?: MessageType;
  // Offline queue status
  status?: "sent" | "queued" | "failed";
  // PDF bijlage velden
  pdfUrl?: string;
  pdfFileName?: string;
  pdfSizeBytes?: number;
  pendingDocDelegation?: DocEntry["pendingDocDelegation"];
  shareUrl?: string;
  analysisTaskId?: string;
  // Voice memo velden
  audioUri?: string;
  audioDuration?: number; // seconds
  // Delegatie velden
  delegationTaskId?: string;
  assignedAgent?: string;
  pageCount?: number;
  // Voice memo attached indicator
  audioAttached?: boolean;
  // Local decision metadata on the existing owner-bound message, not an MC task.
  delegationDecision?: "rejected" | "confirmed";
  sourceAudioTranscript?: string;
};

const CHAT_STORAGE_KEY = "higgins_chat_history_v2";
const VOICE_AUTOPLAY_KEY = "@higgins_settings_voice_autoplay";
const VOICE_SPEED_KEY = "@higgins_settings_voice_speed";
let mediaIdentity = 0;
const nextMediaId = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${++mediaIdentity}`;
const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5] as const;

const getInitialMessage = (name: string | null, lang: string): Message => {
  const greetings: Record<string, string> = {
    nl: name ? `Goedemiddag, ${name}. Ik ben Higgins, uw Chief of Staff & Butler. Hoe kan ik u vandaag van dienst zijn?` : "Goedemiddag. Ik ben Higgins, uw Chief of Staff & Butler. Hoe kan ik u vandaag van dienst zijn?",
    de: name ? `Guten Tag, ${name}. Ich bin Higgins, Ihr Chief of Staff & Butler. Wie kann ich Ihnen heute behilflich sein?` : "Guten Tag. Ich bin Higgins, Ihr Chief of Staff & Butler. Wie kann ich Ihnen heute behilflich sein?",
    en: name ? `Good afternoon, ${name}. I am Higgins, your Chief of Staff & Butler. How may I assist you today?` : "Good afternoon. I am Higgins, your Chief of Staff & Butler. How may I assist you today?",
  };
  return {
    id: "0",
    role: "assistant",
    content: greetings[lang] ?? greetings.nl,
    timestamp: new Date(),
    type: "text",
  };
};

export default function ChatScreen() {
  const { width } = useWindowDimensions();
  const compact = width < 480;
  const reducedMotion = useSystemReducedMotion();
  const { t, language } = useLanguage();
  const { setChatActive, notifyReply } = useChatUnread();
  const router = useRouter();
  const params = useLocalSearchParams<{ prefill?: string; startMeeting?: string }>();
  const { owner: sessionOwner, records: commandRecords, failure: commandFailure, reconnect } = useCommandTasks();
  const [chatReady, setChatReady] = useState(false);
  const [sessionVersion, setSessionVersion] = useState(0);
  const [messagesOwner, setMessagesOwner] = useState<string>();
  const [submissionFailure, setSubmissionFailure] = useState<ReturnType<typeof classifyFailure>>();
  const submissionLock = useRef(false);
  const uploadFlight = useRef<string | undefined>(undefined);
  const generateFlight = useRef<string | undefined>(undefined);
  const exportFlight = useRef<string | undefined>(undefined);
  const adoptionFlight = useRef<string | undefined>(undefined);
  // Invalidate synchronously on render: an old callback cannot cross A -> B -> A.
  const lifetime = useRef({ owner: sessionOwner, generation: 0, mounted: true });
  if (lifetime.current.owner !== sessionOwner) {
    lifetime.current = { owner: sessionOwner, generation: lifetime.current.generation + 1, mounted: true };
  }
  const renderAuthGeneration = getAuthGeneration();
  const renderMcEpoch = mcDeviceSessions.getSessionEpoch();
  type ActionScope = { owner: string; generation: number; authGeneration: number; mcEpoch: number };
  const isCurrent = useCallback((scope: ActionScope) => lifetime.current.mounted &&
    lifetime.current.owner === scope.owner && lifetime.current.generation === scope.generation && scope.authGeneration === getAuthGeneration() && scope.mcEpoch === mcDeviceSessions.getSessionEpoch(), []);
  const beginAction = useCallback((): ActionScope | undefined => {
    if (renderAuthGeneration !== getAuthGeneration() || renderMcEpoch !== mcDeviceSessions.getSessionEpoch() || !chatReady || !sessionOwner || messagesOwner !== sessionOwner || !lifetime.current.mounted || lifetime.current.owner !== sessionOwner) {
      setSubmissionFailure("auth"); return;
    }
    return { owner: sessionOwner, generation: lifetime.current.generation, authGeneration: getAuthGeneration(), mcEpoch: mcDeviceSessions.getSessionEpoch() };
  }, [chatReady, sessionOwner, messagesOwner, renderAuthGeneration, renderMcEpoch]);
  const verifyScope = useCallback(async (scope: ActionScope) => {
    if (!isCurrent(scope)) return false;
    if ((await commandSession()).owner !== scope.owner) throw new CommandError("auth");
    return isCurrent(scope);
  }, [isCurrent]);
  const [legacyQueued, setLegacyQueued] = useState(0);
  useEffect(() => { getQueue().then(queue => setLegacyQueued(queue.length)); }, []);
  const [legacyHistoryAvailable, setLegacyHistoryAvailable] = useState(false);
  useEffect(() => {
    Promise.all([AsyncStorage.getItem(CHAT_STORAGE_KEY), AsyncStorage.getItem("@higgins_legacy_chat_owner_v1"), AsyncStorage.getItem("@higgins_legacy_chat_imported_v1")])
      .then(([history, bound, imported]) => setLegacyHistoryAvailable(!!history && (!bound || bound === sessionOwner) && imported !== sessionOwner));
  }, [sessionOwner]);

  // Flag the chat as focused so incoming replies don't count as unread while reading.
  useFocusEffect(
    useCallback(() => {
      setChatActive(true);
      return () => setChatActive(false);
    }, [setChatActive]),
  );

  // Fire a light local notification when Higgins replies while the app is backgrounded
  // or the user is on another tab. No-op on web / when permission is missing.
  const notifyHigginsReply = useCallback(async (preview: string) => {
    const scope = sessionOwner ? { owner: sessionOwner, generation: lifetime.current.generation, authGeneration: getAuthGeneration(), mcEpoch: mcDeviceSessions.getSessionEpoch() } : undefined;
    if (!scope || !isCurrent(scope)) return;
    notifyReply();
    if (Platform.OS === "web") return;
    try {
      const settings = await Notifications.getPermissionsAsync();
      if (!settings.granted || !isCurrent(scope)) return;
      await Notifications.scheduleNotificationAsync({
        content: {
          title: "Higgins",
          body: preview.length > 120 ? preview.slice(0, 117) + "…" : preview,
          sound: true,
        },
        trigger: null,
      });
    } catch (_) {}
  }, [notifyReply, sessionOwner, isCurrent]);
  const [userName, setUserName] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [mcCloudOnline, setMcCloudOnline] = useState<boolean | null>(null);
  // Dynamische agent statussen — bijgewerkt na echte Manus API activering
  const [agentStatuses, setAgentStatuses] = useState<Record<string, AgentStatus>>({});
  const listRef = useRef<FlatList>(null);
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const meetingPulseAnim = useRef(new Animated.Value(1)).current;
  const historyRef = useRef<Array<{ role: "user" | "assistant"; content: string }>>([]);

  // Vergadering opname state
  const [isMeetingRecording, setIsMeetingRecording] = useState(false);
  const [meetingResult, setMeetingResult] = useState<{ transcript: string; summary: string; scope: ActionScope } | null>(null);
  const [meetingError, setMeetingError] = useState(false);
  const [showMeetingModal, setShowMeetingModal] = useState(false);
  const [isProcessingMeeting, setIsProcessingMeeting] = useState(false);
  const [meetingDuration, setMeetingDuration] = useState(0);
  const meetingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // ─── TTS playback state ─────────────────────────────────────────────────────
  const [playingMsgId, setPlayingMsgId] = useState<string | null>(null);
  const [isSpeakLoading, setIsSpeakLoading] = useState(false);
  const [voiceAutoPlay, setVoiceAutoPlay] = useState(false);
  const [voiceSpeed, setVoiceSpeed] = useState<number>(1);
  const audioPlayerRef = useRef<AudioPlayer | null>(null);
  const playbackGeneration = useRef(0);
  const autoPlayTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Track the last voice memo transcript to attach as context to the next message
  const pendingAudioTranscriptRef = useRef<string | null>(null);

  // Load voice auto-play preference and speed
  useEffect(() => {
    AsyncStorage.getItem(VOICE_AUTOPLAY_KEY).then((val) => {
      if (val === "true") setVoiceAutoPlay(true);
    });
    AsyncStorage.getItem(VOICE_SPEED_KEY).then((val) => {
      if (val) {
        const parsed = parseFloat(val);
        if (!isNaN(parsed) && SPEED_OPTIONS.includes(parsed as any)) setVoiceSpeed(parsed);
      }
    });
  }, []);

  // MC-cloud health polling (every 30s)
  useEffect(() => {
    let mounted = true;
    const check = async () => {
      try {
        const base = getApiBaseUrl();
        const resp = await fetch(`${base}/api/proxy-health`, { signal: AbortSignal.timeout(10_000) });
        if (!mounted) return;
        if (resp.ok) {
          const data = await resp.json();
          setMcCloudOnline(!!data.mcCloudReachable);
        } else {
          setMcCloudOnline(false);
        }
      } catch { if (mounted) setMcCloudOnline(false); }
    };
    check();
    const iv = setInterval(check, 30_000);
    return () => { mounted = false; clearInterval(iv); };
  }, []);

  // Cleanup audio player on unmount
  useEffect(() => {
    lifetime.current.mounted = true;
    return () => {
      lifetime.current.mounted = false;
      lifetime.current.generation++;
      playbackGeneration.current++;
      clearTimeout(autoPlayTimer.current);
      if (audioPlayerRef.current) {
        try { audioPlayerRef.current.pause(); } catch (_) {}
        try { audioPlayerRef.current.remove(); } catch (_) {}
        audioPlayerRef.current = null;
      }
    };
  }, []);

  // tRPC mutations
  const transcribeMutation = trpc.higgins.transcribe.useMutation({ retry: false });
  const transcribeMeetingMutation = trpc.higgins.transcribeMeeting.useMutation({ retry: false });
  const generatePdfMutation = trpc.higgins.generatePdf.useMutation({ retry: false });
  const exportChatMutation = trpc.higgins.exportChat.useMutation({ retry: false });
  const speakMutation = trpc.higgins.speak.useMutation({ retry: false });
  const uploadPdfMutation = trpc.higgins.uploadPdf.useMutation({ retry: false });

  // ─── TTS playback functions ──────────────────────────────────────────────────
  const stopPlayback = useCallback(() => {
    playbackGeneration.current++;
    clearTimeout(autoPlayTimer.current);
    if (audioPlayerRef.current) {
      try { audioPlayerRef.current.pause(); } catch (_) {}
      try { audioPlayerRef.current.remove(); } catch (_) {}
      audioPlayerRef.current = null;
    }
    setPlayingMsgId(null);
    setIsSpeakLoading(false);
  }, []);

  const cycleSpeed = useCallback(() => {
    setVoiceSpeed((prev) => {
      const idx = SPEED_OPTIONS.indexOf(prev as any);
      const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
      AsyncStorage.setItem(VOICE_SPEED_KEY, String(next));
      // Update current player speed if playing
      if (audioPlayerRef.current) {
        try { audioPlayerRef.current.setPlaybackRate(next); } catch (_) {}
      }
      return next;
    });
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, []);

  const playMessage = useCallback(async (msgId: string, text: string, agentName?: string) => {
    // If already playing this message, stop it
    if (playingMsgId === msgId) {
      stopPlayback();
      return;
    }

    // Stop any current playback first
    stopPlayback();
    const scope = beginAction();
    if (!scope) return;
    const generation = playbackGeneration.current;
    const current = () => isCurrent(scope) && generation === playbackGeneration.current;

    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setIsSpeakLoading(true);
    setPlayingMsgId(msgId);

    try {
      if (!await verifyScope(scope) || !current()) return;
      const result = await speakMutation.mutateAsync({
        text: text.substring(0, 5000),
        agentName: agentName || "Higgins",
      });
      if (!await verifyScope(scope) || !current()) return;
      if (!result.success || !result.audioBase64) {
        throw new CommandError("provider");
      }

      // Create a data URI from the base64 audio
      const dataUri = `data:audio/mpeg;base64,${result.audioBase64}`;

      // Write to temp file for native playback (data URIs may not work on all platforms)
      let audioSource: string;
      if (Platform.OS !== "web" && FileSystem.cacheDirectory) {
        const tempPath = `${FileSystem.cacheDirectory}tts_${msgId}.mp3`;
        await FileSystem.writeAsStringAsync(tempPath, result.audioBase64, {
          encoding: FileSystem.EncodingType.Base64,
        });
        audioSource = tempPath;
      } else {
        audioSource = dataUri;
      }
      if (!current()) return;
      const player = createAudioPlayer(audioSource);
      audioPlayerRef.current = player;
      setIsSpeakLoading(false);

      // Set playback speed
      try { player.setPlaybackRate(voiceSpeed); } catch (_) {}

      // Listen for playback end
      player.addListener("playbackStatusUpdate", (status) => {
        if (status.didJustFinish && current() && audioPlayerRef.current === player) {
          setPlayingMsgId(null);
          try { player.remove(); } catch (_) {}
          audioPlayerRef.current = null;
        }
      });

      player.play();
    } catch (error) {
      if (!current()) return;
      setSubmissionFailure(classifyFailure(error));
      setPlayingMsgId(null);
      setIsSpeakLoading(false);
    }
  }, [playingMsgId, stopPlayback, speakMutation, voiceSpeed, beginAction, isCurrent, verifyScope]);

  // Auto-play TTS for new assistant messages
  const autoPlayTTS = useCallback((text: string, msgId: string, agentName?: string) => {
    if (!voiceAutoPlay) return;
    // Don't auto-play error messages or very short messages
    if (text.length < 10) return;
    const scope = beginAction();
    if (!scope) return;
    const generation = playbackGeneration.current;
    clearTimeout(autoPlayTimer.current);
    // Small delay to let the UI update first
    autoPlayTimer.current = setTimeout(() => {
      if (isCurrent(scope) && playbackGeneration.current === generation) void playMessage(msgId, text, agentName);
    }, 300);
  }, [voiceAutoPlay, playMessage, beginAction, isCurrent]);

  // Voice recorder (voor chat mic)
  const audioRecorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const recorderState = useAudioRecorderState(audioRecorder);
  const isRecording = recorderState.isRecording;

  // Meeting recorder (apart exemplaar)
  const meetingRecorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);

  // Use the shared system preference; stop each local loop at cleanup.
  useEffect(() => {
    if (!isRecording || reducedMotion) { pulseAnim.stopAnimation(); pulseAnim.setValue(1); return; }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulseAnim, { toValue: 1.25, duration: 600, useNativeDriver: true }),
      Animated.timing(pulseAnim, { toValue: 1, duration: 600, useNativeDriver: true }),
    ]));
    loop.start();
    return () => { loop.stop(); pulseAnim.stopAnimation(); pulseAnim.setValue(1); };
  }, [isRecording, reducedMotion, pulseAnim]);

  useEffect(() => {
    if (!isMeetingRecording || reducedMotion) { meetingPulseAnim.stopAnimation(); meetingPulseAnim.setValue(1); return; }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(meetingPulseAnim, { toValue: 1.15, duration: 800, useNativeDriver: true }),
      Animated.timing(meetingPulseAnim, { toValue: 1, duration: 800, useNativeDriver: true }),
    ]));
    loop.start();
    return () => { loop.stop(); meetingPulseAnim.stopAnimation(); meetingPulseAnim.setValue(1); };
  }, [isMeetingRecording, reducedMotion, meetingPulseAnim]);

  // Vergadering timer
  useEffect(() => {
    if (isMeetingRecording) {
      setMeetingDuration(0);
      meetingTimerRef.current = setInterval(() => {
        setMeetingDuration((prev) => prev + 1);
      }, 1000);
    } else {
      if (meetingTimerRef.current) {
        clearInterval(meetingTimerRef.current);
        meetingTimerRef.current = null;
      }
    }
    return () => {
      if (meetingTimerRef.current) clearInterval(meetingTimerRef.current);
    };
  }, [isMeetingRecording]);

  // ─── Persistente chat opslag ──────────────────────────────────────────────
  const saveMessages = useCallback(async (msgs: Message[]) => {
    if (!sessionOwner) return;
    const scope = { owner: sessionOwner, generation: lifetime.current.generation, authGeneration: getAuthGeneration(), mcEpoch: mcDeviceSessions.getSessionEpoch() };
    try {
      // Sla de laatste 50 berichten op (zonder het initiële welkomstbericht)
      const toSave = msgs.slice(-50).map(m => ({
        ...m,
        timestamp: m.timestamp.toISOString(),
      }));
      await runOwnerStorageOperation(AsyncStorage, async () => {
        if (!isCurrent(scope)) return;
        await AsyncStorage.setItem(commandChatStorageKey(sessionOwner), JSON.stringify(toSave));
      });
    } catch (_) {}
  }, [sessionOwner, isCurrent]);

  const updateMessages = useCallback((scope: ActionScope, update: (previous: Message[]) => Message[]) => {
    if (!isCurrent(scope)) return;
    setMessages(previous => {
      if (!isCurrent(scope)) return previous;
      const next = update(previous);
      void saveMessages(next);
      return next;
    });
  }, [isCurrent, saveMessages]);
  const upsertMessage = useCallback((scope: ActionScope, message: Message) => {
    updateMessages(scope, previous => {
      const index = previous.findIndex(item => item.id === message.id);
      if (index < 0) return [...previous, message];
      return previous.map(item => item.id === message.id ? { ...item, ...message } : item);
    });
  }, [updateMessages]);

  // The journal also restores replies/receipts after relaunch. Stable message IDs
  // replace an acceptance reply with its result; they never append duplicate bubbles.
  useEffect(() => {
    if (!chatReady || messagesOwner !== sessionOwner || commandRecords.length === 0) return;
    setMessages(previous => {
      const next = [...previous];
      const upsert = (message: Message) => {
        const index = next.findIndex(item => item.id === message.id);
        if (index < 0) next.push(message); else next[index] = { ...next[index], ...message };
      };
      for (const record of commandRecords) {
        if (record.owner !== sessionOwner) continue;
        upsert({ id: record.requestId, requestId: record.requestId, role: "user", content: record.displayText,
          timestamp: new Date(record.createdAt), type: "text", status: record.state === "queued" ? "queued" : "sent" });
        if (record.response) upsert({ id: `${record.requestId}_reply`, requestId: record.requestId,
          role: "assistant", content: record.response.reply, timestamp: new Date(record.createdAt + 1), type: "text" });
      }
      next.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
      void saveMessages(next);
      historyRef.current = next.filter(item => item.type !== "pdf" && (!item.requestId || commandRecords.some(record => record.requestId === item.requestId && record.state === "completed")))
        .map(item => ({ role: item.role, content: item.content })).slice(-20);
      return next;
    });
  }, [commandRecords, chatReady, messagesOwner, sessionOwner, saveMessages]);

  const previousCommandStates = useRef(new Map<string, string>());
  useEffect(() => {
    if (!chatReady || messagesOwner !== sessionOwner) return;
    for (const record of commandRecords) {
      if (record.owner !== sessionOwner) continue;
      if (previousCommandStates.current.get(record.requestId) === "processing" && record.state === "completed" && record.response) {
        notifyHigginsReply(record.response.reply);
        autoPlayTTS(record.response.reply, `${record.requestId}_reply`);
      }
      previousCommandStates.current.set(record.requestId, record.state);
    }
  }, [commandRecords, notifyHigginsReply, autoPlayTTS, chatReady, messagesOwner, sessionOwner]);

  // Legacy queue entries have no owner binding. Preserve them and require an
  // explicit recovery action instead of automatically sending under a different login.
  const recoverLegacyQueue = useCallback(async () => {
    if (submissionLock.current) return;
    submissionLock.current = true;
    try {
      for (const item of await getQueue()) {
        if (!sessionOwner) return;
        const record = await commandTasks.enqueue({ message: item.text, history: [], userName: userName ?? undefined, language }, item.text, item.id, sessionOwner);
        await dequeueMessage(item.id); // Only after successful durable transfer.
        await commandTasks.advance(record.requestId);
      }
      setLegacyQueued((await getQueue()).length);
    } catch (error) { setSubmissionFailure(classifyFailure(error)); }
    finally { submissionLock.current = false; }
  }, [userName, language, sessionOwner]);

  const recoverLegacyHistory = useCallback(async () => {
    if (adoptionFlight.current) return;
    const scope = beginAction();
    if (!scope) return;
    const flight = nextMediaId("adoption");
    adoptionFlight.current = flight;
    const ensureCurrent = () => { if (!isCurrent(scope)) throw new CommandError("auth"); };
    try {
      if (!await verifyScope(scope)) return;
      const restored = await adoptLegacyChatHistory(AsyncStorage, scope.owner, ensureCurrent);
      if (!await verifyScope(scope)) return;
      ensureCurrent();
      setMessages(restored.map(message => ({ ...message, timestamp: new Date(message.timestamp) })) as Message[]);
      setLegacyHistoryAvailable(false);
      // Preserve old attachment metadata; unknown relative URLs remain non-openable.
    } catch (error) { if (isCurrent(scope)) setSubmissionFailure(classifyFailure(error)); }
    finally { if (adoptionFlight.current === flight) adoptionFlight.current = undefined; }
  }, [beginAction, verifyScope, isCurrent]);

  // ─── PDF upload handler ───────────────────────────────────────────────────
  const handleUploadPdf = useCallback(async () => {
    if (uploadFlight.current) return;
    const scope = beginAction();
    if (!scope) return;
    // Reserve synchronously BEFORE any picker/session await. Never replay a mutation.
    const flight = nextMediaId("upload");
    uploadFlight.current = flight;
    setIsUploading(true);
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    try {
      if (!await verifyScope(scope)) return;
      const result = await DocumentPicker.getDocumentAsync({ type: "application/pdf", copyToCacheDirectory: true, multiple: true });
      if (!isCurrent(scope) || result.canceled || !result.assets?.length) return;
      if (result.assets.length > 10) throw new Error("PDF_INVALID");
      for (let i = 0; i < result.assets.length; i++) {
        if (!isCurrent(scope)) return;
        const asset = result.assets[i];
        const fileId = `${flight}_${i}`;
        try {
          const fileName = chatPdfName(asset);
          const base64 = await readPickedFileBase64(asset, {
            platform: Platform.OS, maxBytes: MAX_DOCUMENT_BYTES,
            readNative: uri => {
              if (!isCurrent(scope)) throw new CommandError("auth");
              return FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
            },
          });
          validateChatPdfBytes(base64);
          if (!await verifyScope(scope)) return;
          upsertMessage(scope, { id: `${fileId}_user`, role: "user", content: `📎 ${fileName}`, timestamp: new Date(), type: "text" });
          const response = await uploadPdfMutation.mutateAsync({ base64, fileName, mimeType: "application/pdf", userName: userName ?? undefined, language });
          if (!await verifyScope(scope)) return;
          const doc = parseChatDocumentResponse(response, `${fileId}_pdf`);
          upsertMessage(scope, { id: doc.id, role: "assistant", timestamp: new Date(), ...chatDocumentFields(doc) });
        } catch (error) {
          if (!isCurrent(scope)) return;
          setSubmissionFailure(classifyFailure(error));
          upsertMessage(scope, { id: `${fileId}_error`, role: "assistant", content: documentFailureText(error, language), timestamp: new Date(), type: "text" });
          if (documentRequiresSignIn(error)) return;
        }
      }
    } catch (error) {
      if (isCurrent(scope)) { setSubmissionFailure(classifyFailure(error)); Alert.alert(documentCopy(language, "Bijlage", "Anhang", "Attachment"), documentFailureText(error, language)); }
    } finally {
      if (uploadFlight.current === flight) uploadFlight.current = undefined;
      if (isCurrent(scope)) setIsUploading(false);
    }
  }, [userName, language, uploadPdfMutation, beginAction, isCurrent, verifyScope, upsertMessage]);

  // Owner-bound history only. Unbound legacy history remains untouched on disk.
  useEffect(() => {
    let active = true;
    setChatReady(false);
    setMessages([]);
    setInput("");
    setMeetingResult(null);
    setMeetingError(false);
    setShowMeetingModal(false);
    setIsMeetingRecording(false);
    setIsProcessingMeeting(false);
    setMeetingDuration(0);
    setIsLoading(false);
    setIsUploading(false);
    setIsTranscribing(false);
    setIsGeneratingPdf(false);
    setIsExporting(false);
    setSubmissionFailure(undefined);
    submissionLock.current = false;
    previousCommandStates.current.clear();
    stopPlayback();
    historyRef.current = [];
    setPendingDelegation(null);
    setAgentStatuses({});
    pendingAudioTranscriptRef.current = null;
    setMessagesOwner(sessionOwner);
    const restoreScope = sessionOwner ? { owner: sessionOwner, generation: lifetime.current.generation, authGeneration: getAuthGeneration(), mcEpoch: mcDeviceSessions.getSessionEpoch() } : undefined;
    (async () => {
      if (restoreScope) {
        try { if (!await verifyScope(restoreScope) || !active) return; }
        catch { if (active) setSubmissionFailure("auth"); return; }
      }
      const storedName = await AsyncStorage.getItem("higgins_user_name");
      if (!active || (restoreScope && !isCurrent(restoreScope))) return;
      setUserName(storedName);
      try {
        const stored = sessionOwner ? await AsyncStorage.getItem(commandChatStorageKey(sessionOwner)) : null;
        if (!active || (restoreScope && !isCurrent(restoreScope))) return;
        const parsed = stored ? JSON.parse(stored) as Array<Message & { timestamp: string }> : [];
        const restored = parsed.map(message => ({ ...message, timestamp: new Date(message.timestamp) }));
        setMessages(restored.length ? restored : [getInitialMessage(storedName, language)]);
        historyRef.current = restored.filter(message => message.type !== "pdf")
          .map(message => ({ role: message.role, content: message.content })).slice(-20);
      } catch { if (active) setMessages([getInitialMessage(storedName, language)]); }
      if (active) setChatReady(true);
    })();
    return () => { active = false; };
    // A language switch changes copy, not the authenticated conversation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionOwner, sessionVersion]);

  // A deliberate Tower entry is a local draft, not a personal command. Consume
  // its route parameter so an owner-bound root remount cannot reintroduce it.
  const consumedPrefill = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (typeof params.prefill !== "string") { consumedPrefill.current = undefined; return; }
    if (chatReady && messagesOwner === sessionOwner && consumedPrefill.current !== params.prefill) {
      consumedPrefill.current = params.prefill;
      setInput(params.prefill);
      router.setParams({ prefill: undefined });
    }
  }, [params.prefill, chatReady, sessionOwner, messagesOwner, router]);

  // ─── Bouw agent status context voor Higgins ─────────────────────────────
  // Alleen geactiveerde agents worden meegestuurd — geen misleidende hardcoded statussen
  const buildAgentContext = (): string => {
    const activeAgents = Object.entries(agentStatuses);
    if (activeAgents.length === 0) return "";
    const lines = activeAgents.map(([name, info]) => {
      const statusLabel = info.status === "busy" ? "bezig" : "actief";
      const taskIdNote = info.taskId ? ` (Manus taak: ${info.taskId})` : "";
      return `- ${name}: ${statusLabel} — ${info.task}${taskIdNote}`;
    });
    return `\n\nGEACTIVEERDE AGENTS VIA MANUS API (dit zijn echte actieve taken):\n${lines.join("\n")}`;
  };

  // ─── Pending delegation state (for confirmation UX) ─────────────────────
  const [pendingDelegation, setPendingDelegation] = useState<{
    targetAgent: string;
    targetDepartment: string | null;
    taskDescription: string;
    confidence: number;
    msgId: string;
    additionalTargets?: Array<{ agent: string; department: string; task: string }>;
  } | null>(null);

  useEffect(() => {
    if (renderAuthGeneration !== getAuthGeneration() || renderMcEpoch !== mcDeviceSessions.getSessionEpoch() || !chatReady || !sessionOwner || messagesOwner !== sessionOwner) return;
    const proposalRecord = commandRecords.find(record => {
      const proposal = record.response?.pendingDelegation;
      if (record.owner !== sessionOwner || !proposal || record.state !== "completed") return false;
      if (messages.find(message => message.id === `${record.requestId}_reply`)?.delegationDecision) return false;
      // A durable confirmation already exists: never manufacture a second task.
      return !commandRecords.some(candidate => candidate.owner === sessionOwner &&
        candidate.createdAt >= record.createdAt && candidate.input.confirmDelegation?.targetAgent === proposal.targetAgent &&
        candidate.input.confirmDelegation.taskDescription === proposal.taskDescription);
    });
    const proposal = proposalRecord?.response?.pendingDelegation;
    setPendingDelegation(proposal && proposalRecord ? { ...proposal, msgId: `${proposalRecord.requestId}_reply`,
      additionalTargets: proposal.additionalTargets?.map(target => ({ ...target, department: target.department ?? "" })) } : null);
  }, [commandRecords, messages, chatReady, sessionOwner, messagesOwner]);

  // ─── Bevestig via dezelfde duurzame higgins.chat-route ──────────────────
  const confirmDelegation = useCallback(async () => {
    if (!pendingDelegation || submissionLock.current) return;
    const scope = beginAction();
    if (!scope) return;
    submissionLock.current = true;
    setIsLoading(true);
    setSubmissionFailure(undefined);
    try {
      if (!await verifyScope(scope)) return;
      const record = await commandTasks.enqueue({
        message: "__confirm__", history: [], userName: userName ?? undefined, language,
        confirmDelegation: {
          targetAgent: pendingDelegation.targetAgent,
          taskDescription: pendingDelegation.taskDescription,
          additionalTargets: pendingDelegation.additionalTargets?.map(target => ({ agent: target.agent, task: target.task })),
          audioTranscript: messages.find(message => message.id === pendingDelegation.msgId)?.sourceAudioTranscript ??
            messages.find(message => `${message.requestId}_reply` === pendingDelegation.msgId && message.role === "user")?.sourceAudioTranscript,
        },
      }, `Akkoord: ${pendingDelegation.targetAgent} — ${pendingDelegation.taskDescription}`, undefined, sessionOwner);
      if (!isCurrent(scope)) return;
      // Persistence succeeded; retries/relaunch must reuse this record, not a new confirmation.
      updateMessages(scope, previous => previous.map(message => message.id === pendingDelegation.msgId ? { ...message, delegationDecision: "confirmed" } : message));
      setPendingDelegation(null);
      pendingAudioTranscriptRef.current = null;
      await commandTasks.advance(record.requestId);
    } catch (error) { if (isCurrent(scope)) setSubmissionFailure(classifyFailure(error)); }
    finally { if (isCurrent(scope)) { submissionLock.current = false; setIsLoading(false); } }
  }, [pendingDelegation, userName, language, sessionOwner, messages, beginAction, verifyScope, isCurrent, updateMessages]);

  const rejectDelegation = useCallback(() => {
    const scope = beginAction();
    if (!scope || !pendingDelegation) return;
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    updateMessages(scope, previous => previous.map(message => message.id === pendingDelegation.msgId ? { ...message, delegationDecision: "rejected" } : message));
    setPendingDelegation(null); // Rejects a local proposal, not a running cloud task.
  }, [beginAction, pendingDelegation, updateMessages]);

  // ─── Bestaand chatcontract: durable request -> receipt -> status/result ──
  const sendMessage = useCallback(async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || submissionLock.current) return;
    const scope = beginAction();
    if (!scope) return;
    submissionLock.current = true;
    setIsLoading(true);
    setSubmissionFailure(undefined);
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    try {
      if (!await verifyScope(scope)) return;
      const agentContext = buildAgentContext();
      const audioTranscript = pendingAudioTranscriptRef.current;
      // The current public CC contract has no top-level audioTranscript field.
      const audioContext = audioTranscript && audioTranscript !== text ? `\n\nBijgevoegde spraaktranscriptie:\n${audioTranscript}` : "";
      const record = await commandTasks.enqueue({
        message: text + agentContext + audioContext,
        history: historyRef.current.slice(-10).map(turn => ({ role: turn.role, content: String(turn.content).slice(0, 8000) })),
        userName: userName ?? undefined, language,
      }, text, undefined, sessionOwner);
      if (!isCurrent(scope)) return;
      // Input is cleared only after durable local persistence, never on auth/storage failure.
      setInput(previous => previous.trim() === text ? "" : previous);
      if (audioTranscript) upsertMessage(scope, { id: record.requestId, requestId: record.requestId, role: "user", content: text,
        timestamp: new Date(), type: "text", audioAttached: true, sourceAudioTranscript: audioTranscript });
      pendingAudioTranscriptRef.current = null;
      const outcome = await commandTasks.advance(record.requestId);
      if (!isCurrent(scope)) return;
      const result = outcome.response;
      if (result?.delegation && outcome.state === "processing") {
        setAgentStatuses(previous => ({ ...previous, [result.delegation!.agent]: {
          status: "busy", task: text.slice(0, 60), taskId: result.delegation!.taskId,
        } }));
      }
      if (result?.pendingDelegation) {
        const proposal = result.pendingDelegation;
        if (audioTranscript) upsertMessage(scope, { id: `${record.requestId}_reply`, requestId: record.requestId, role: "assistant", content: result.reply,
          timestamp: new Date(), type: "text", sourceAudioTranscript: audioTranscript });
        setPendingDelegation({ ...proposal, msgId: `${record.requestId}_reply`,
          additionalTargets: proposal.additionalTargets?.map(target => ({ ...target, department: target.department ?? "" })) });
      }
      if (result && outcome.state === "completed") {
        notifyHigginsReply(result.reply);
        autoPlayTTS(result.reply, `${record.requestId}_reply`);
      }
    } catch (error) { if (isCurrent(scope)) setSubmissionFailure(classifyFailure(error)); }
    finally {
      if (isCurrent(scope)) {
        submissionLock.current = false;
        setIsLoading(false);
      }
    }
  }, [input, sessionOwner, userName, language, notifyHigginsReply, autoPlayTTS, beginAction, verifyScope, isCurrent, upsertMessage]);

  // ─── PDF genereren van het laatste Higgins antwoord ───────────────────────
  const handleGeneratePdf = useCallback(async () => {
    const scope = beginAction();
    if (!scope || generateFlight.current) return;
    // Zoek het laatste assistant bericht
    const lastAssistant = [...messages].reverse().find(m => m.role === "assistant" && m.type === "text");
    if (!lastAssistant) return;
    const flight = nextMediaId("generated");
    generateFlight.current = flight;

    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setIsGeneratingPdf(true);

    try {
      if (!await verifyScope(scope)) return;
      const result = await generatePdfMutation.mutateAsync({
        title: "Higgins Rapport",
        content: lastAssistant.content,
        userName: userName ?? undefined,
        language,
      });
      if (!await verifyScope(scope)) return;
      const caption = documentCopy(language, "Ik heb het rapport voor u gegenereerd in de Carpe Diem huisstijl.", "Ich habe den Bericht im Carpe-Diem-Stil für Sie erstellt.", "I generated the report for you in the Carpe Diem style.");
      const doc = parseChatDocumentResponse(result, flight, caption);
      const pdfMsg: Message = { id: doc.id, role: "assistant", timestamp: new Date(), ...chatDocumentFields(doc) };

      if (Platform.OS !== "web") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      upsertMessage(scope, pdfMsg);
    } catch (err) {
      if (!isCurrent(scope)) return;
      setSubmissionFailure(classifyFailure(err));
      Alert.alert(documentCopy(language, "PDF fout", "PDF-Fehler", "PDF error"), documentFailureText(err, language));
      if (Platform.OS !== "web") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } finally {
      if (generateFlight.current === flight) generateFlight.current = undefined;
      if (isCurrent(scope)) setIsGeneratingPdf(false);
    }
  }, [messages, generatePdfMutation, userName, language, beginAction, verifyScope, isCurrent, upsertMessage, isGeneratingPdf]);

  // ─── Export hele chat als PDF ─────────────────────────────────────────────────────────────────
  const handleExportChat = useCallback(async () => {
    const scope = beginAction();
    if (!scope || exportFlight.current) return;
    if (messages.length === 0) return;
    const flight = nextMediaId("export");
    exportFlight.current = flight;
    if (Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setIsExporting(true);

    try {
      if (!await verifyScope(scope)) return;
      const exportMessages = messages
        .filter(m => (m.type ?? "text") === "text" || m.type === "voiceMemo" || (m.type === "pdf" && !!m.content))
        .map(m => ({
          role: m.role,
          content: m.content,
          timestamp: m.timestamp instanceof Date ? m.timestamp.toISOString() : String(m.timestamp),
          type: m.type === "pdf" ? "text" : m.type ?? "text",
          assignedAgent: m.assignedAgent ?? undefined,
          audioAttached: m.audioAttached ?? undefined,
        }));

      const result = await exportChatMutation.mutateAsync({
        messages: exportMessages,
        userName: userName ?? undefined,
        language,
      });
      if (!await verifyScope(scope)) return;
      const doc = parseChatDocumentResponse(result, flight, "", "Higgins Chat.pdf");
      const url = documentOpenUrl(doc.url);
      if (!url) throw new CommandError("protocol");
      if (!isCurrent(scope)) return;
      await Linking.openURL(url);
      if (isCurrent(scope) && Platform.OS !== "web") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err) {
      if (!isCurrent(scope)) return;
      setSubmissionFailure(classifyFailure(err));
      Alert.alert(documentCopy(language, "Export mislukt", "Export fehlgeschlagen", "Export failed"), documentFailureText(err, language));
      if (Platform.OS !== "web") Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } finally {
      if (exportFlight.current === flight) exportFlight.current = undefined;
      if (isCurrent(scope)) setIsExporting(false);
    }
  }, [messages, exportChatMutation, userName, language, t, beginAction, verifyScope, isCurrent, isExporting]);

  // ─── Chat mic: Voice-to-Higgins ───────────────────────────────────────────
  const recordStartRef = useRef<number>(0);
  const recordingScope = useRef<ActionScope | undefined>(undefined);
  const recordingKind = useRef<"memo" | "meeting" | undefined>(undefined);
  const recorderBusy = useRef(false);
  useEffect(() => () => {
    recordingScope.current = undefined;
    recordingKind.current = undefined;
    recorderBusy.current = false;
    // Local cleanup is not a claim that submitted cloud processing was cancelled.
    try { void Promise.resolve(audioRecorder.stop()).catch(() => {}); } catch (_) {}
    try { void Promise.resolve(meetingRecorder.stop()).catch(() => {}); } catch (_) {}
  }, [sessionOwner, audioRecorder, meetingRecorder]);

  // Reuse the existing picked-file client cap; not a claimed MC/provider duration limit.
  const readRecording = useCallback(async (uri: string, scope: ActionScope) => {
    const info = await FileSystem.getInfoAsync(uri);
    if (!isCurrent(scope)) throw new CommandError("auth");
    if (!info.exists || !("size" in info) || !Number.isFinite(info.size) || info.size <= 0) throw new Error("FILE_SIZE_INVALID");
    return readPickedFileBase64({ uri, size: info.size }, {
      platform: Platform.OS,
      readNative: async fileUri => {
        if (!isCurrent(scope)) throw new CommandError("auth");
        return FileSystem.readAsStringAsync(fileUri, { encoding: FileSystem.EncodingType.Base64 });
      },
    });
  }, [isCurrent]);

  // Auth and MC-local epoch transitions stop LOCAL media synchronously, not cloud tasks.
  useEffect(() => {
    const invalidateMedia = () => {
      lifetime.current.generation++;
      stopPlayback();
      clearInterval(meetingTimerRef.current ?? undefined);
      meetingTimerRef.current = null;
      recordingScope.current = undefined;
      recordingKind.current = undefined;
      recorderBusy.current = false;
      pendingAudioTranscriptRef.current = null;
      setIsMeetingRecording(false);
      setMeetingDuration(0);
      setMeetingResult(null);
      setShowMeetingModal(false);
      setIsProcessingMeeting(false);
      setIsTranscribing(false);
      setIsUploading(false);
      setIsGeneratingPdf(false);
      setIsExporting(false);
      setInput("");
      setMessages([]);
      setMessagesOwner(undefined);
      setChatReady(false);
      setSessionVersion(version => version + 1);
      setSubmissionFailure("auth");
      try { void Promise.resolve(audioRecorder.stop()).catch(() => {}); } catch (_) {}
      try { void Promise.resolve(meetingRecorder.stop()).catch(() => {}); } catch (_) {}
    };
    const unsubscribeAuth = subscribeAuthChanges(invalidateMedia);
    const unsubscribeMc = mcDeviceSessions.subscribeSessionChanges(invalidateMedia);
    return () => { unsubscribeAuth(); unsubscribeMc(); };
  }, [stopPlayback, audioRecorder, meetingRecorder]);

  const handleVoicePress = useCallback(async () => {
    if (Platform.OS === "web" || recorderBusy.current || isTranscribing || isProcessingMeeting || recordingKind.current === "meeting") return;
    const scope = beginAction();
    if (!scope) return;
    recorderBusy.current = true;
    let memoId: string | undefined;
    try {
      if (!await verifyScope(scope)) return;
      if (isRecording || recordingKind.current === "memo") {
        const startScope = recordingScope.current;
        await audioRecorder.stop();
        if (!startScope || !isCurrent(startScope) || !isCurrent(scope)) return;
        recordingKind.current = undefined;
        const uri = audioRecorder.uri;
        if (!uri) throw new CommandError("provider");
        const memoMsg: Message = { id: nextMediaId("vm"), role: "user", content: "", timestamp: new Date(), type: "voiceMemo",
          audioUri: uri, audioDuration: Math.max(1, Math.round((Date.now() - recordStartRef.current) / 1000)) };
        memoId = memoMsg.id;
        upsertMessage(scope, memoMsg);
        setIsTranscribing(true);
        const draftAtStart = input;
        const base64 = await readRecording(uri, scope);
        if (!await verifyScope(scope)) return;
        const result = await transcribeMutation.mutateAsync({ audioBase64: base64, mimeType: "audio/m4a" });
        if (!await verifyScope(scope)) return;
        if (result.success === false || typeof result.text !== "string" || !result.text.trim()) throw new CommandError("provider");
        upsertMessage(scope, { ...memoMsg, content: result.text });
        // Do not replace a draft edited while transcription was in flight.
        setInput(previous => {
          if (!isCurrent(scope) || previous !== draftAtStart) return previous;
          pendingAudioTranscriptRef.current = result.text;
          return result.text;
        });
      } else {
        const permission = await requestRecordingPermissionsAsync();
        if (!isCurrent(scope)) return;
        if (!permission.granted) throw new CommandError("forbidden");
        await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true });
        if (!isCurrent(scope)) return;
        await audioRecorder.prepareToRecordAsync();
        if (!isCurrent(scope)) return;
        recordStartRef.current = Date.now();
        recordingScope.current = scope;
        recordingKind.current = "memo";
        audioRecorder.record();
      }
    } catch (error) {
      if (!isCurrent(scope)) return;
      recordingKind.current = undefined;
      setSubmissionFailure(classifyFailure(error));
      if (memoId) updateMessages(scope, previous => previous.map(message => message.id === memoId ? { ...message, content: documentCopy(language, "(Transcriptie mislukt)", "(Transkription fehlgeschlagen)", "(Transcription failed)") } : message));
    } finally {
      if (isCurrent(scope)) { recorderBusy.current = false; setIsTranscribing(false); }
    }
  }, [isRecording, isTranscribing, isProcessingMeeting, input, audioRecorder, transcribeMutation, beginAction, verifyScope, isCurrent, upsertMessage, updateMessages, readRecording]);

  // ─── Vergadering opname starten / stoppen ─────────────────────────────────
  const handleMeetingPress = useCallback(async () => {
    if (Platform.OS === "web" || recorderBusy.current || isTranscribing || isProcessingMeeting || recordingKind.current === "memo") return;
    const scope = beginAction();
    if (!scope) return;
    recorderBusy.current = true;
    try {
      if (!await verifyScope(scope)) return;
      if (isMeetingRecording || recordingKind.current === "meeting") {
        const startScope = recordingScope.current;
        setIsMeetingRecording(false);
        await meetingRecorder.stop();
        if (!startScope || !isCurrent(startScope) || !isCurrent(scope)) return;
        recordingKind.current = undefined;
        const uri = meetingRecorder.uri;
        if (!uri) throw new CommandError("provider");
        setIsProcessingMeeting(true);
        setMeetingError(false);
        setMeetingResult(null);
        setShowMeetingModal(true);
        const base64 = await readRecording(uri, scope);
        if (!await verifyScope(scope)) return;
        const result = await transcribeMeetingMutation.mutateAsync({ audioBase64: base64, mimeType: "audio/m4a", userName: userName ?? undefined });
        if (!await verifyScope(scope)) return;
        if (result.success === false || typeof result.summary !== "string" || !result.summary.trim() || typeof result.transcript !== "string" || !result.transcript.trim()) throw new CommandError("provider");
        setMeetingResult({ transcript: result.transcript, summary: result.summary, scope });
      } else {
        const permission = await requestRecordingPermissionsAsync();
        if (!isCurrent(scope)) return;
        if (!permission.granted) throw new CommandError("forbidden");
        await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true });
        if (!isCurrent(scope)) return;
        setMeetingResult(null);
        setMeetingError(false);
        await meetingRecorder.prepareToRecordAsync();
        if (!isCurrent(scope)) return;
        recordingScope.current = scope;
        recordingKind.current = "meeting";
        meetingRecorder.record();
        setIsMeetingRecording(true);
      }
    } catch (error) {
      if (!isCurrent(scope)) return;
      recordingKind.current = undefined;
      setIsMeetingRecording(false);
      setMeetingResult(null);
      setMeetingError(true);
      setShowMeetingModal(true);
      setSubmissionFailure(classifyFailure(error));
    } finally {
      if (isCurrent(scope)) { recorderBusy.current = false; setIsProcessingMeeting(false); }
    }
  }, [isMeetingRecording, isTranscribing, isProcessingMeeting, meetingRecorder, transcribeMeetingMutation, userName, beginAction, verifyScope, isCurrent, readRecording]);

  const meetingShortcutUsed = useRef(false);
  useEffect(() => {
    if (params.startMeeting !== "true" || Platform.OS === "web" || !chatReady || !sessionOwner || meetingShortcutUsed.current) return;
    const scope = { owner: sessionOwner, generation: lifetime.current.generation, authGeneration: getAuthGeneration(), mcEpoch: mcDeviceSessions.getSessionEpoch() };
    const timer = setTimeout(() => {
      if (!isCurrent(scope)) return;
      meetingShortcutUsed.current = true;
      void handleMeetingPress();
    }, 500);
    return () => clearTimeout(timer);
  }, [params.startMeeting, chatReady, sessionOwner, isCurrent, handleMeetingPress]);

  const sendSummaryToChat = useCallback(async () => {
    if (!meetingResult || meetingError || !isCurrent(meetingResult.scope)) return;
    setShowMeetingModal(false);
    await sendMessage(`Hier is de samenvatting van mijn vergadering. Analyseer de actiepunten en bepaal of er taken gedelegeerd moeten worden aan het team:\n\n${meetingResult.summary}`);
  }, [meetingResult, meetingError, isCurrent, sendMessage]);

  const formatTime = (date: Date) =>
    date.toLocaleTimeString("nl-NL", { hour: "2-digit", minute: "2-digit" });

  const formatDuration = (seconds: number) => {
    const m = Math.floor(seconds / 60).toString().padStart(2, "0");
    const s = (seconds % 60).toString().padStart(2, "0");
    return `${m}:${s}`;
  };

  const formatFileSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  // Keep tracker completion bound to this screen's owner/generation.
  const pdfComplete = (scope: ActionScope, messageId: string, result: string | null) => {
    updateMessages(scope, previous => previous.map(item => item.id === messageId && item.delegationTaskId ? { ...item,
      content: item.content + (result ? `\n\n${result}` : ""), analysisTaskId: item.analysisTaskId ?? item.delegationTaskId, delegationTaskId: undefined } : item));
  };

  // ─── Render bericht ───────────────────────────────────────────────────────
  const renderMessage = ({ item }: { item: Message }) => {
    const isUser = item.role === "user";
    const command = commandRecords.find(record => record.requestId === item.requestId);
    const scope = sessionOwner ? { owner: sessionOwner, generation: lifetime.current.generation, authGeneration: getAuthGeneration(), mcEpoch: mcDeviceSessions.getSessionEpoch() } : undefined;

    if (item.type === "pdf") {
      return (
        <View style={[styles.messageRow]}>
          <HigginsAvatar size={32} />
          <PdfCard msg={item} language={language} formatFileSize={formatFileSize}
            isActive={() => !!scope && isCurrent(scope)}
            onComplete={result => { if (scope) pdfComplete(scope, item.id, result); }} />
        </View>
      );
    }

    return renderNonPdf(item, isUser, command, scope);
  };

  const renderNonPdf = (item: Message, isUser: boolean, command: (typeof commandRecords)[number] | undefined, scope: ActionScope | undefined) => {
    if (item.type === "voiceMemo" && item.audioUri) {
      return (
        <View style={[styles.messageRow, isUser && styles.messageRowUser]}>
          {!isUser && <HigginsAvatar size={32} />}
          <VoiceMemoCard
            key={`${sessionVersion}:${item.id}`}
            audioUri={item.audioUri}
            isActive={() => !!scope && isCurrent(scope)}
            duration={item.audioDuration ?? 0}
            transcript={item.content || undefined}
            labels={{
              voiceMemo: t.chat.voiceMemo ?? "Voice memo",
              voiceMemoDuration: t.chat.voiceMemoDuration ?? "Duration",
              voiceMemoTranscript: t.chat.voiceMemoTranscript ?? "Transcript",
            }}
          />
        </View>
      );
    }

    return (
      <View style={[styles.messageRow, isUser && styles.messageRowUser]}>
        {!isUser && <HigginsAvatar size={32} />}
        <View style={[styles.bubble, isUser ? styles.bubbleUser : styles.bubbleAssistant]}>
          <Text style={[styles.bubbleText, isUser && styles.bubbleTextUser]}>
            {item.content}
          </Text>
          {command && (!isUser || !command.response) && (
            <CommandTaskStatus record={command} language={language}
              onReconnect={() => { void commandTasks.advance(command.requestId, true).catch(error => setSubmissionFailure(classifyFailure(error))); }} />
          )}
          {/* Delegation result tracker — polls and shows agent result inline */}
          {!isUser && !!item.delegationTaskId && !!item.assignedAgent && (
            <DelegationTracker
              taskId={item.delegationTaskId}
              agentName={item.assignedAgent}
              language={language}
              userName={userName ?? undefined}
              onComplete={(status, resultText) => {
                if (!scope || !isCurrent(scope)) return;
                // Persist the result into the message for history
                updateMessages(scope, prev => {
                  const updated = prev.map(m =>
                    m.id === item.id
                      ? {
                          ...m,
                          content: m.content + (resultText ? `\n\n📋 Resultaat:\n${resultText}` : ""),
                          // Clear delegationTaskId so tracker won't re-poll on next load
                          delegationTaskId: undefined,
                        }
                      : m
                  );
                  return updated;
                });
              }}
            />
          )}
          {/* Inline delegatie-bevestiging knoppen */}
          {!isUser && pendingDelegation && pendingDelegation.msgId === item.id && (
            <View style={styles.delegationConfirmRow}>
              <View style={styles.delegationInfoRow}>
                <Text style={styles.delegationInfoText}>
                  → {pendingDelegation.targetAgent}{pendingDelegation.targetDepartment ? ` (${pendingDelegation.targetDepartment})` : ""}
                </Text>
                {pendingDelegation.additionalTargets && pendingDelegation.additionalTargets.length > 0 && (
                  pendingDelegation.additionalTargets.map((t, idx) => (
                    <Text key={idx} style={styles.delegationInfoText}>
                      → {t.agent}{t.department ? ` (${t.department})` : ""}
                    </Text>
                  ))
                )}
              </View>
              <View style={styles.delegationBtnRow}>
                <Pressable
                  style={({ pressed }) => [styles.delegationBtnConfirm, pressed && { opacity: 0.7 }]}
                  accessibilityRole="button"
                  accessibilityLabel={documentCopy(language, "Delegatie bevestigen", "Delegation bestätigen", "Confirm delegation")}
                  onPress={confirmDelegation}
                >
                  <Text style={styles.delegationBtnConfirmText}>
                    {pendingDelegation.additionalTargets && pendingDelegation.additionalTargets.length > 0
                      ? `${documentCopy(language, "Alle activeren", "Alle aktivieren", "Activate all")} (${1 + pendingDelegation.additionalTargets.length}) ✓`
                      : documentCopy(language, "Akkoord ✓", "Bestätigen ✓", "Confirm ✓")}
                  </Text>
                </Pressable>
                <Pressable
                  style={({ pressed }) => [styles.delegationBtnReject, pressed && { opacity: 0.7 }]}
                  accessibilityRole="button"
                  accessibilityLabel={documentCopy(language, "Voorstel afwijzen", "Vorschlag ablehnen", "Reject proposal")}
                  onPress={rejectDelegation}
                >
                  <Text style={styles.delegationBtnRejectText}>{documentCopy(language, "Nee", "Nein", "No")}</Text>
                </Pressable>
              </View>
            </View>
          )}
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            {isUser && item.audioAttached && (
              <Text style={{ fontSize: 10, color: "#00D4D4" }}>🎤</Text>
            )}
            {isUser && item.status === "queued" && (
              <Text style={{ fontSize: 10, color: "#F59E0B" }}>⏳</Text>
            )}
            {isUser && item.status === "failed" && (
              <Text style={{ fontSize: 10, color: "#EF4444" }}>⚠️</Text>
            )}
            <Text style={[styles.bubbleTime, isUser && styles.bubbleTimeUser]}>
              {formatTime(item.timestamp)}
            </Text>
            {/* Speaker button + waveform for assistant messages */}
            {!isUser && item.content.length > 10 && (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
                <Pressable
                  onPress={() => playMessage(item.id, item.content, item.assignedAgent || "Higgins")}
                  accessibilityRole="button"
                  accessibilityLabel={playingMsgId === item.id ? t.chat.speakerStop : t.chat.speakerPlay}
                  style={({ pressed }) => [{
                    minWidth: 44,
                    minHeight: 44,
                    alignItems: "center",
                    justifyContent: "center",
                    paddingHorizontal: 6,
                    paddingVertical: 2,
                    borderRadius: 10,
                    backgroundColor: playingMsgId === item.id ? "rgba(0,212,212,0.2)" : "transparent",
                    opacity: pressed ? 0.6 : 1,
                  }]}
                >
                  <Text style={{ fontSize: 14 }}>
                    {playingMsgId === item.id
                      ? (isSpeakLoading ? "⏳" : "⏸️")
                      : "🔊"}
                  </Text>
                </Pressable>
                {/* Waveform animation — visible during playback */}
                {playingMsgId === item.id && !isSpeakLoading && (
                  <VoiceWaveform isPlaying={true} color={C.cyan} height={14} barCount={4} barWidth={2} />
                )}
                {/* Speed button — only visible when this message is playing */}
                {playingMsgId === item.id && !isSpeakLoading && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={documentCopy(language, "Afspeelsnelheid wijzigen", "Wiedergabegeschwindigkeit ändern", "Change playback speed")}
                    onPress={cycleSpeed}
                    style={({ pressed }) => [{
                      minWidth: 44,
                      minHeight: 44,
                      alignItems: "center",
                      justifyContent: "center",
                      paddingHorizontal: 5,
                      paddingVertical: 1,
                      borderRadius: 8,
                      backgroundColor: "rgba(0,212,212,0.15)",
                      opacity: pressed ? 0.6 : 1,
                    }]}
                  >
                    <Text style={{ fontSize: 11, color: C.cyan, fontFamily: FONT_BOLD }}>
                      {voiceSpeed}x
                    </Text>
                  </Pressable>
                )}
              </View>
            )}
          </View>
        </View>
      </View>
    );
  };

  // Controleer of er een recent assistant bericht is om PDF van te maken
  const hasRecentAssistantMessage = messages.some(m => m.role === "assistant" && m.type === "text");

  return (
    <ScreenContainer containerClassName="bg-background">
      <AppBackground>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={0}
      >

        {/* Header */}
        <View style={[styles.header, compact && styles.headerCompact]}>
          <HigginsAvatar size={42} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={styles.headerName}>{t.chat.title}</Text>
            <View style={styles.headerStatus}>
              <View style={[styles.headerStatusDot, { backgroundColor: mcCloudOnline ? "#34D399" : "#FF4D6A" }]} />
              <Text style={styles.headerStatusText}>{!sessionOwner ? (language === "de" ? "MC-Anmeldung erforderlich" : language === "en" ? "MC sign-in required" : "MC-aanmelding vereist") : mcCloudOnline === null ? "…" : mcCloudOnline ? t.chat.statusOnline : t.chat.statusOffline}</Text>
            </View>
          </View>
          {/* Taalwisselaar */}
          <LanguageSwitcher />
          {/* Export chat knop */}
          {messages.length > 0 && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t.chat.exportChat}
              style={({ pressed }) => [{
                minWidth: 44,
                minHeight: 44,
                alignItems: "center",
                justifyContent: "center",
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 8,
                backgroundColor: isExporting ? "rgba(0,212,212,0.2)" : "transparent",
                opacity: pressed ? 0.6 : 1,
              }]}
              onPress={handleExportChat}
              disabled={isExporting}
            >
              <Text style={{ fontSize: 18 }}>{isExporting ? "⏳" : "💾"}</Text>
            </Pressable>
          )}
          {/* Vergadering opname knop in header */}
          {Platform.OS !== "web" && (
            <Animated.View style={{ transform: [{ scale: meetingPulseAnim }] }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={isMeetingRecording ? t.chat.meetingBannerStop : t.chat.meetingButton}
                style={[styles.meetingButton, isMeetingRecording && styles.meetingButtonActive]}
                onPress={handleMeetingPress}
              >
                <Text style={styles.meetingButtonIcon}>{isMeetingRecording ? "⏹" : "🎤"}</Text>
                {(!compact || isMeetingRecording) && <Text style={[styles.meetingButtonLabel, isMeetingRecording && { color: C.red }]}>
                  {isMeetingRecording ? formatDuration(meetingDuration) : t.chat.meetingButton}
                </Text>}
              </Pressable>
            </Animated.View>
          )}
        </View>

        {(submissionFailure || commandFailure || !sessionOwner) && (
          <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
            <CommandTaskStatus record={{ state: "blocked", failure: submissionFailure || commandFailure || "auth" }} language={language}
              onReconnect={() => { setSubmissionFailure(undefined); void reconnect(); }} />
          </View>
        )}
        {legacyQueued > 0 && (
          <Pressable accessibilityRole="button" onPress={recoverLegacyQueue} style={{ minHeight: 44, paddingHorizontal: 16, justifyContent: "center" }}>
            <Text style={{ color: C.amber, fontSize: 12 }}>{language === "de" ? "Alte gespeicherte Nachrichten wiederaufnehmen" : language === "en" ? "Resume old saved messages" : "Oude opgeslagen berichten hervatten"} ({legacyQueued})</Text>
          </Pressable>
        )}
        {sessionOwner && legacyHistoryAvailable && (
          <Pressable accessibilityRole="button" onPress={recoverLegacyHistory} style={{ minHeight: 44, paddingHorizontal: 16, justifyContent: "center" }}>
            <Text style={{ color: C.amber, fontSize: 12 }}>{language === "de" ? "Alten lokalen Chat für dieses Konto übernehmen" : language === "en" ? "Adopt old local chat for this account" : "Oude lokale chat overnemen voor dit account"}</Text>
          </Pressable>
        )}
        {/* Messages */}
        <FlatList
          ref={listRef}
          data={messagesOwner === sessionOwner ? messages : []}
          keyExtractor={(item) => item.id}
          renderItem={renderMessage}
          contentContainerStyle={styles.messageList}
          showsVerticalScrollIndicator={false}
          onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: false })}
        />

        {/* Typing / transcribing / PDF indicator */}
        {(isLoading || isTranscribing || isGeneratingPdf || isUploading) && (
          <View style={styles.typingRow}>
            <HigginsAvatar size={32} />
            <View style={[styles.bubble, styles.bubbleAssistant, styles.typingBubble]}>
              {isTranscribing
                ? <Text style={[styles.bubbleText, { fontSize: 12 }]}>🎙 {documentCopy(language, "Transcriberen...", "Transkription...", "Transcribing...")}</Text>
                : isUploading
                  ? <Text style={[styles.bubbleText, { fontSize: 12 }]}>📎 {t.chat.uploadUploading}</Text>
                : isGeneratingPdf
                  ? <Text style={[styles.bubbleText, { fontSize: 12 }]}>📄 {documentCopy(language, "PDF genereren...", "PDF wird erstellt...", "Generating PDF...")}</Text>
                  : <TypingDots color={C.cyan} />
              }
            </View>
          </View>
        )}

        {/* Vergadering opname banner */}
        {isMeetingRecording && (
          <View style={styles.meetingBanner}>
            <View style={styles.meetingBannerDot} />
            <Text style={styles.meetingBannerText}>
              {t.chat.meetingBannerText} · {formatDuration(meetingDuration)}
            </Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t.chat.meetingBannerStop} onPress={handleMeetingPress} style={styles.meetingBannerStop}>
              <Text style={styles.meetingBannerStopText}>{t.chat.meetingBannerStop}</Text>
            </Pressable>
          </View>
        )}

        {/* Input bar */}
        <View style={[styles.inputRow, compact && styles.inputRowCompact]}>
          {Platform.OS !== "web" && (
            <Animated.View style={{ transform: [{ scale: pulseAnim }] }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={isRecording ? t.chat.speakerStop : t.chat.voiceMemo}
                style={[styles.voiceButton, isRecording && styles.voiceButtonActive]}
                onPress={handleVoicePress}
              >
                <Text style={styles.voiceButtonIcon}>{isRecording ? "⏹" : "🎤"}</Text>
              </Pressable>
            </Animated.View>
          )}

          {/* Paperclip / bijlage knop */}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t.chat.uploadButton}
            style={({ pressed }) => [styles.attachButton, pressed && { opacity: 0.7 }, isUploading && { opacity: 0.4 }]}
            onPress={handleUploadPdf}
            disabled={isUploading || isLoading}
          >
            {isUploading
              ? <ActivityIndicator size="small" color={C.cyan} />
              : <Text style={styles.attachButtonIcon}>📎</Text>
            }
          </Pressable>

          <TextInput
            style={styles.input}
            accessibilityLabel={t.chat.placeholder}
            value={messagesOwner === sessionOwner ? input : ""}
            onChangeText={setInput}
            placeholder={t.chat.placeholder}
            placeholderTextColor={C.muted}
            multiline
            returnKeyType="send"
            onSubmitEditing={() => sendMessage()}
            blurOnSubmit={Platform.OS !== "web"}
          />

          {/* PDF genereer knop — zichtbaar als er een recent assistant bericht is */}
          {hasRecentAssistantMessage && !isLoading && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={documentCopy(language, "PDF genereren", "PDF erstellen", "Generate PDF")}
              style={({ pressed }) => [styles.pdfButton, pressed && { opacity: 0.7 }]}
              onPress={handleGeneratePdf}
              disabled={isGeneratingPdf}
            >
              <Text style={styles.pdfButtonIcon}>📄</Text>
            </Pressable>
          )}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t.chat.sendButton}
            style={({ pressed }) => [
              styles.sendButton,
              (!input.trim() || isLoading) && styles.sendButtonDisabled,
              pressed && { opacity: 0.8 },
            ]}
            onPress={() => sendMessage()}
            disabled={!input.trim() || isLoading}
          >
            <Text style={styles.sendButtonText}>›</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>

      {/* Vergadering resultaat modal */}
      <Modal
        visible={showMeetingModal && messagesOwner === sessionOwner && !!sessionOwner}
        animationType={reducedMotion ? "none" : "slide"}
        presentationStyle="pageSheet"
        onRequestClose={() => setShowMeetingModal(false)}
      >
        <View style={styles.modal}>
          <View style={styles.modalHeader}>
            <HigginsAvatar size={36} />
            <View style={{ flex: 1 }}>
              <Text style={styles.modalTitle}>{meetingError ? (language === "de" ? "Verarbeitung fehlgeschlagen" : language === "en" ? "Processing failed" : "Verwerking mislukt") : isProcessingMeeting ? t.chat.meetingModalProcessing : t.chat.meetingModalTitle}</Text>
              <Text style={styles.modalSubtitle}>{meetingError ? (language === "de" ? "Keine Zusammenfassung verfügbar" : language === "en" ? "No summary available" : "Geen samenvatting beschikbaar") : isProcessingMeeting ? t.chat.meetingModalProcessingSubtext : t.chat.meetingModalSubtitle}</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel={documentCopy(language, "Sluiten", "Schließen", "Close")} onPress={() => setShowMeetingModal(false)} style={styles.modalClose}>
              <Text style={styles.modalCloseText}>✕</Text>
            </Pressable>
          </View>

          {isProcessingMeeting ? (
            <View style={styles.modalLoading}>
              <ActivityIndicator size="large" color={C.cyan} />
              <Text style={styles.modalLoadingText}>{t.chat.meetingModalProcessing}</Text>
              <Text style={styles.modalLoadingSubtext}>{t.chat.meetingModalProcessingSubtext}</Text>
            </View>
          ) : meetingResult ? (
            <ScrollView style={styles.modalContent} showsVerticalScrollIndicator={false}>
              <View style={styles.modalSection}>
                <Text style={styles.modalSectionLabel}>📋 {t.chat.meetingModalSummaryLabel}</Text>
                <Text style={styles.modalSectionText}>{meetingResult.summary}</Text>
              </View>
              <View style={styles.modalSection}>
                <Text style={styles.modalSectionLabel}>📝 {t.chat.meetingModalTranscriptLabel}</Text>
                <Text style={[styles.modalSectionText, { color: C.muted, fontSize: 13 }]}>
                  {meetingResult.transcript}
                </Text>
              </View>
              <View style={{ height: 24 }} />
            </ScrollView>
          ) : null}

          {!isProcessingMeeting && !meetingError && meetingResult && isCurrent(meetingResult.scope) && (
            <View style={styles.modalFooter}>
              <Pressable
                style={({ pressed }) => [styles.modalBtn, pressed && { opacity: 0.8 }]}
                accessibilityRole="button"
                accessibilityLabel={t.chat.meetingModalSendToChat}
                onPress={sendSummaryToChat}
              >
                <Text style={styles.modalBtnText}>{t.chat.meetingModalSendToChat}</Text>
              </Pressable>
            </View>
          )}
        </View>
      </Modal>
      </AppBackground>
    </ScreenContainer>
  );
}

// Stable identity: typing and command updates must not remount a task poller.
function PdfCard({ msg, language, formatFileSize, isActive, onComplete }: {
  msg: Message; language: string; formatFileSize: (bytes: number) => string;
  isActive: () => boolean; onComplete: (result: string | null) => void;
}) {
  const [isOpening, setIsOpening] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const openUrl = msg.pdfUrl ? documentOpenUrl(msg.pdfUrl) : null;
  const openLabel = documentCopy(language, "PDF openen", "PDF öffnen", "Open PDF");
  const handleOpen = async () => {
    if (!openUrl || !isActive()) return;
    setIsOpening(true);
    try {
      if (!isActive() || !mounted.current) return;
      await Linking.openURL(openUrl);
    } catch (_) {
      if (isActive() && mounted.current) Alert.alert(documentCopy(language, "PDF fout", "PDF-Fehler", "PDF error"), documentCopy(language, "Kan de PDF niet openen.", "PDF kann nicht geöffnet werden.", "Cannot open the PDF."));
    } finally {
      if (isActive() && mounted.current) setIsOpening(false);
    }
  };
  return (
    <View style={styles.pdfCard}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 8 }}>
        <View style={styles.pdfIconWrap}><Text style={styles.pdfIcon}>📄</Text></View>
        <View style={{ flex: 1 }}>
          <Text style={styles.pdfName} numberOfLines={1}>{msg.pdfFileName ?? "Higgins Rapport.pdf"}</Text>
          <Text style={styles.pdfMeta}>PDF · {msg.pdfSizeBytes ? formatFileSize(msg.pdfSizeBytes) : "—"}</Text>
        </View>
      </View>
      {!!msg.content && <Text style={styles.pdfCaption} numberOfLines={3}>{msg.content}</Text>}
      {!!msg.delegationTaskId && <DelegationTracker taskId={msg.delegationTaskId} agentName={msg.assignedAgent ?? "Higgins"} language={language}
        onComplete={(_status, result) => { if (mounted.current && isActive()) onComplete(result); }} />}
      {!!msg.pendingDocDelegation && <Text style={styles.pdfCaption}>{documentCopy(language, "Voorstel opgeslagen; niet gedelegeerd", "Vorschlag gespeichert; nicht delegiert", "Proposal saved; not delegated")}: {msg.pendingDocDelegation.targetAgent}</Text>}
      {!openUrl && <Text style={styles.pdfCaption}>{documentCopy(language, "Download niet beschikbaar; bestandsmetadata bewaard.", "Download nicht verfügbar; Dateimetadaten gespeichert.", "Download unavailable; file metadata retained.")}</Text>}
      <Pressable accessibilityRole="button" accessibilityLabel={openLabel} accessibilityState={{ disabled: isOpening || !openUrl }} style={({ pressed }) => [styles.pdfOpenBtn, pressed && { opacity: 0.7 }]} onPress={handleOpen} disabled={isOpening || !openUrl}>
        {isOpening ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Text style={styles.pdfOpenBtnText}>{language === "de" ? "Öffnen" : language === "en" ? "Open" : "Openen"} ↓</Text>}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.border, backgroundColor: C.surface },
  headerCompact: { gap: 6, paddingHorizontal: 12 },
  headerName: { fontSize: 16, fontWeight: "800", color: C.text, fontFamily: FONT_BOLD },
  headerStatus: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 2 },
  headerStatusDot: { width: 6, height: 6, borderRadius: 3 },
  headerStatusText: { fontSize: 11, color: C.cyan, fontFamily: FONT, letterSpacing: 0.3 },
  meetingButton: { flexDirection: "row", alignItems: "center", gap: 5, minWidth: 44, minHeight: 44, justifyContent: "center", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20, backgroundColor: C.surface2, borderWidth: 1, borderColor: C.cyanBorder },
  meetingButtonActive: { backgroundColor: C.redDim, borderColor: C.red },
  meetingButtonIcon: { fontSize: 16 },
  meetingButtonLabel: { fontSize: 12, fontWeight: "700", color: C.cyan, fontFamily: FONT_BOLD },
  meetingBanner: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: C.redDim, borderTopWidth: 1, borderTopColor: C.red },
  meetingBannerDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: C.red },
  meetingBannerText: { flex: 1, fontSize: 13, color: C.red, fontFamily: FONT, fontWeight: "600" },
  meetingBannerStop: { minHeight: 44, minWidth: 44, justifyContent: "center", paddingHorizontal: 12, paddingVertical: 5, borderRadius: 12, backgroundColor: C.red },
  meetingBannerStopText: { fontSize: 12, fontWeight: "800", color: "#fff", fontFamily: FONT_BOLD },
  messageList: { padding: 16, gap: 12 },
  messageRow: { flexDirection: "row", alignItems: "flex-end", gap: 8, marginBottom: 8 },
  messageRowUser: { flexDirection: "row-reverse" },
  bubble: { maxWidth: "78%", borderRadius: 18, padding: 12 },
  bubbleAssistant: {
    backgroundColor: "rgba(255,255,255,0.05)",
    borderWidth: 1,
    borderColor: "rgba(0,212,212,0.2)",
    borderBottomLeftRadius: 4,
    shadowColor: "#00D4D4",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 10,
  },
  bubbleUser: {
    backgroundColor: "rgba(0,212,212,0.1)",
    borderWidth: 1,
    borderColor: "rgba(0,212,212,0.4)",
    borderBottomRightRadius: 4,
    shadowColor: "#00D4D4",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.18,
    shadowRadius: 10,
  },
  bubbleText: { fontSize: 15, color: C.text, fontFamily: FONT, lineHeight: 22 },
  bubbleTextUser: { color: C.cyan },
  bubbleTime: { fontSize: 10, color: C.muted, marginTop: 4, fontFamily: FONT },
  bubbleTimeUser: { textAlign: "right" },
  typingRow: { flexDirection: "row", alignItems: "flex-end", gap: 8, paddingHorizontal: 16, paddingBottom: 8 },
  typingBubble: { paddingVertical: 10, paddingHorizontal: 16 },
  inputRow: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: "rgba(0,212,212,0.2)",
    backgroundColor: "rgba(10,12,14,0.85)",
  },
  voiceButton: { width: 44, height: 44, borderRadius: 22, backgroundColor: C.surface2, borderWidth: 1, borderColor: C.cyanBorder, alignItems: "center", justifyContent: "center" },
  inputRowCompact: { paddingHorizontal: 12, gap: 6 },
  voiceButtonActive: { backgroundColor: "rgba(255,77,106,0.2)", borderColor: C.red },
  voiceButtonIcon: { fontSize: 18 },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    maxHeight: 120,
    backgroundColor: "rgba(255,255,255,0.06)",
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: 12,
    color: C.text,
    fontSize: 16,
    fontFamily: FONT,
    borderWidth: 1,
    borderColor: "rgba(0,212,212,0.25)",
  },
  pdfButton: { width: 44, height: 44, borderRadius: 22, backgroundColor: C.surface2, borderWidth: 1, borderColor: C.pdfBorder, alignItems: "center", justifyContent: "center" },
  pdfButtonIcon: { fontSize: 18 },
  attachButton: { width: 44, height: 44, borderRadius: 22, backgroundColor: C.surface2, borderWidth: 1, borderColor: C.cyanBorder, alignItems: "center", justifyContent: "center" },
  attachButtonIcon: { fontSize: 18 },
  sendButton: { width: 44, height: 44, borderRadius: 22, backgroundColor: C.cyan, alignItems: "center", justifyContent: "center" },
  sendButtonDisabled: { backgroundColor: C.surface2, borderWidth: 1, borderColor: C.border },
  sendButtonText: { fontSize: 24, color: C.bg, fontWeight: "900", marginTop: -2 },
  // PDF kaart — Manus witte documentkaart stijl
  pdfCard: { maxWidth: "88%", backgroundColor: "#FFFFFF", borderRadius: 10, borderWidth: 1, borderColor: "#E5E7EB", padding: 14, shadowColor: "#000", shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.07, shadowRadius: 4, elevation: 2 },
  pdfIconWrap: { width: 36, height: 36, backgroundColor: "#EBF4FF", borderRadius: 6, alignItems: "center", justifyContent: "center" },
  pdfIcon: { fontSize: 20 },
  pdfInfo: { flex: 1, gap: 2 },
  pdfName: { fontSize: 14, fontWeight: "700", color: "#111111", fontFamily: FONT_BOLD },
  pdfMeta: { fontSize: 11, color: "#666666", fontFamily: FONT },
  pdfCaption: { fontSize: 12, color: "#555555", fontFamily: FONT, lineHeight: 18, marginTop: 2, marginBottom: 4 },
  pdfAnalysingBadge: { flexDirection: "row", alignItems: "center", marginTop: 6, marginBottom: 2, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: "#EFF6FF", borderRadius: 6, borderWidth: 1, borderColor: "#BFDBFE", alignSelf: "flex-start" },
  pdfAnalysingText: { fontSize: 11, color: "#1D4ED8", fontFamily: FONT },
  pdfDelegationBadge: { marginTop: 6, marginBottom: 2, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: "#F0FDF4", borderRadius: 6, borderWidth: 1, borderColor: "#BBF7D0", alignSelf: "flex-start" },
  pdfDelegationText: { fontSize: 11, color: "#15803D", fontWeight: "700", fontFamily: FONT_BOLD },
  pdfTaskResult: { fontSize: 11, color: "#374151", fontFamily: FONT, lineHeight: 16, marginTop: 6, marginBottom: 2, paddingHorizontal: 8, paddingVertical: 6, backgroundColor: "#F9FAFB", borderRadius: 6, borderWidth: 1, borderColor: "#E5E7EB" },
  pdfOpenBtn: { minHeight: 44, minWidth: 44, alignSelf: "flex-end", marginTop: 8, paddingHorizontal: 14, paddingVertical: 7, backgroundColor: "#0891b2", borderRadius: 8, alignItems: "center", justifyContent: "center" },
  pdfOpenBtnText: { fontSize: 12, fontWeight: "700", color: "#FFFFFF", fontFamily: FONT_BOLD },
  // Modal
  modal: { flex: 1, backgroundColor: C.bg },
  modalHeader: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 20, paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: C.border, backgroundColor: C.surface },
  modalTitle: { fontSize: 16, fontWeight: "800", color: C.text, fontFamily: FONT_BOLD },
  modalSubtitle: { fontSize: 12, color: C.cyan, fontFamily: FONT, marginTop: 2 },
  modalClose: { width: 44, height: 44, borderRadius: 16, backgroundColor: C.surface2, alignItems: "center", justifyContent: "center" },
  modalCloseText: { fontSize: 14, color: C.muted, fontWeight: "700" },
  modalLoading: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16, padding: 40 },
  modalLoadingText: { fontSize: 16, color: C.text, fontFamily: FONT, textAlign: "center" },
  modalLoadingSubtext: { fontSize: 13, color: C.muted, fontFamily: FONT, textAlign: "center" },
  modalContent: { flex: 1, paddingHorizontal: 20, paddingTop: 20 },
  modalSection: { marginBottom: 24, backgroundColor: C.surface, borderRadius: 16, padding: 16, borderWidth: 1, borderColor: C.border },
  modalSectionLabel: { fontSize: 11, fontWeight: "800", color: C.cyan, fontFamily: FONT_BOLD, letterSpacing: 1, marginBottom: 10 },
  modalSectionText: { fontSize: 15, color: C.text, fontFamily: FONT, lineHeight: 23 },
  modalFooter: { paddingHorizontal: 20, paddingVertical: 16, borderTopWidth: 1, borderTopColor: C.border, backgroundColor: C.surface },
  modalBtn: { backgroundColor: C.cyan, borderRadius: 14, paddingVertical: 14, alignItems: "center" },
  modalBtnText: { fontSize: 15, fontWeight: "800", color: C.bg, fontFamily: FONT_BOLD },
  // Delegation confirmation inline styles
  delegationConfirmRow: { marginTop: 10, paddingTop: 10, borderTopWidth: 0.5, borderTopColor: "rgba(255,255,255,0.15)" },
  delegationInfoRow: { marginBottom: 6 },
  delegationInfoText: { fontSize: 12, color: C.cyan, fontFamily: FONT, opacity: 0.9 },
  delegationBtnRow: { flexDirection: "row", gap: 8 },
  delegationBtnConfirm: { minHeight: 44, minWidth: 44, justifyContent: "center", backgroundColor: C.cyan, paddingHorizontal: 14, paddingVertical: 6, borderRadius: 14 },
  delegationBtnConfirmText: { fontSize: 13, fontWeight: "700", color: C.bg, fontFamily: FONT_BOLD },
  delegationBtnReject: { minHeight: 44, minWidth: 44, justifyContent: "center", backgroundColor: "rgba(255,255,255,0.1)", paddingHorizontal: 14, paddingVertical: 6, borderRadius: 14, borderWidth: 0.5, borderColor: "rgba(255,255,255,0.2)" },
  delegationBtnRejectText: { fontSize: 13, fontWeight: "600", color: C.muted, fontFamily: FONT },
});
