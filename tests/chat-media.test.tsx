import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { File } from "node:buffer";

// Exercise the real screen handlers without mounting Expo, a device or a server.
const h = vi.hoisted(() => {
  const state = {
    slots: [] as any[], cursor: 0, effects: [] as Array<() => void>, cleanups: [] as Array<(() => void) | undefined>,
    owner: "owner-a" as string | undefined, records: [] as any[], platform: "web", params: {} as any,
    storageRead: vi.fn(), reducedMotion: false, animationLoop: vi.fn(), authGeneration: 0, sessionEpoch: 0, language: "nl", authListeners: new Set<() => void>(), sessionListeners: new Set<() => void>(), info: vi.fn(),
    data: new Map<string, string>(), mutations: {} as Record<string, ReturnType<typeof vi.fn>>,
    picker: vi.fn(), readNative: vi.fn(), createPlayer: vi.fn(), audioMode: vi.fn(), alert: vi.fn(), open: vi.fn(),
    enqueue: vi.fn(), advance: vi.fn(), fetch: vi.fn(), permissions: vi.fn(), recorder: {} as any,
    setParams: vi.fn(),
  };
  return state;
});
vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  const changed = (a: any[], b: any[]) => !a || !b || a.length !== b.length || a.some((value, i) => !Object.is(value, b[i]));
  return { ...actual,
    useState: (initial: any) => {
      const i = h.cursor++;
      if (!(i in h.slots)) h.slots[i] = typeof initial === "function" ? initial() : initial;
      return [h.slots[i], (next: any) => { h.slots[i] = typeof next === "function" ? next(h.slots[i]) : next; }];
    },
    useRef: (initial: any) => { const i = h.cursor++; return h.slots[i] ??= { current: initial }; },
    useCallback: (fn: any, deps: any[]) => {
      const i = h.cursor++; const old = h.slots[i];
      if (!old || changed(old.deps, deps)) h.slots[i] = { fn, deps };
      return h.slots[i].fn;
    },
    useMemo: (fn: any, deps: any[]) => {
      const i = h.cursor++; const old = h.slots[i];
      if (!old || changed(old.deps, deps)) h.slots[i] = { value: fn(), deps };
      return h.slots[i].value;
    },
    useEffect: (fn: any, deps: any[]) => {
      const i = h.cursor++; const old = h.slots[i];
      if (!old || changed(old.deps, deps)) {
        h.slots[i] = { deps };
        h.effects.push(() => { h.cleanups[i]?.(); h.cleanups[i] = fn(); });
      }
    },
  };
});
vi.mock("react-native", () => ({
  View: "View", Text: "Text", TextInput: "TextInput", Pressable: "Pressable", FlatList: "FlatList", Modal: "Modal", ScrollView: "ScrollView",
  KeyboardAvoidingView: "KeyboardAvoidingView", ActivityIndicator: "ActivityIndicator", Platform: { get OS() { return h.platform; } },
  AccessibilityInfo: { isReduceMotionEnabled: async () => h.reducedMotion, addEventListener: () => ({ remove: vi.fn() }) },
  StyleSheet: { create: (s: any) => s }, Linking: { openURL: (...a: any[]) => h.open(...a) }, Alert: { alert: (...a: any[]) => h.alert(...a) },
  useWindowDimensions: () => ({ width: 375 }), Animated: { View: "AnimatedView", Value: class { stopAnimation() {} setValue() {} },
    loop: (...a: any[]) => h.animationLoop(...a), sequence: () => ({}), timing: () => ({}) },
}));
vi.mock("@react-native-async-storage/async-storage", () => ({ default: {
  getItem: async (key: string) => h.storageRead(key),
  setItem: async (key: string, value: string) => { h.data.set(key, value); },
} }));
vi.mock("expo-audio", () => ({
  useAudioRecorder: () => h.recorder, useAudioRecorderState: () => ({ isRecording: !!h.recorder.isRecording }), RecordingPresets: { HIGH_QUALITY: {} },
  requestRecordingPermissionsAsync: () => h.permissions(), setAudioModeAsync: (...a: any[]) => h.audioMode(...a),
  createAudioPlayer: (...a: any[]) => h.createPlayer(...a),
}));
vi.mock("expo-file-system/legacy", () => ({ readAsStringAsync: (...a: any[]) => h.readNative(...a), EncodingType: { Base64: "base64" }, cacheDirectory: null, getInfoAsync: (...a: any[]) => h.info(...a) }));
vi.mock("expo-document-picker", () => ({ getDocumentAsync: () => h.picker() }));
vi.mock("expo-haptics", () => ({ impactAsync: vi.fn(), notificationAsync: vi.fn(), ImpactFeedbackStyle: {}, NotificationFeedbackType: {} }));
vi.mock("expo-notifications", () => ({ getPermissionsAsync: async () => ({ granted: false }), scheduleNotificationAsync: vi.fn() }));
vi.mock("expo-router", () => ({ useFocusEffect: () => {}, useLocalSearchParams: () => h.params, useRouter: () => ({ setParams: h.setParams }) }));
vi.mock("@/constants/oauth", () => ({ getApiBaseUrl: () => "https://fixture.invalid" }));
vi.mock("@/lib/command-task-client", async () => await import("../lib/command-task-client"));
vi.mock("@/lib/picked-file", async () => await import("../lib/picked-file"));
vi.mock("@/lib/_core/auth", () => ({ getAuthGeneration: () => h.authGeneration, subscribeAuthChanges: (fn: () => void) => { h.authListeners.add(fn); return () => h.authListeners.delete(fn); } }));
vi.mock("@/lib/trpc", () => ({ trpc: { higgins: new Proxy({}, { get: (_, name: string) => ({ useMutation: () => ({ mutateAsync: h.mutations[name] }) }) }) } }));
vi.mock("@/lib/language-provider", () => ({ useLanguage: () => ({ language: h.language, t: { chat: {
  sendButton: "Verzenden", placeholder: "Bericht", uploadButton: "Bijlage", exportChat: "Export", speakerPlay: "Afspelen", speakerStop: "Stoppen", voiceMemo: "Spraakmemo", meetingButton: "Vergadering", meetingBannerStop: "Stop vergadering", meetingModalTitle: "Vergadering verwerkt", meetingModalSubtitle: "Geanalyseerd", meetingModalSendToChat: "Stuur samenvatting",
} } }) }));
vi.mock("@/lib/chat-unread-provider", () => ({ useChatUnread: () => ({ setChatActive: () => {}, notifyReply: () => {} }) }));
vi.mock("@/lib/mc-device-session-runtime", () => ({ mcDeviceSessions: { getSessionEpoch: () => h.sessionEpoch, subscribeSessionChanges: (fn: () => void) => { h.sessionListeners.add(fn); return () => h.sessionListeners.delete(fn); } } }));
vi.mock("@/lib/command-task-runtime", () => ({ commandSession: async () => ({ owner: h.owner }), commandTasks: {
  enqueue: (...a: any[]) => h.enqueue(...a), advance: (...a: any[]) => h.advance(...a),
} }));
vi.mock("@/hooks/use-command-tasks", () => ({ useCommandTasks: () => ({ owner: h.owner, records: h.records, failure: h.owner ? undefined : "auth", reconnect: vi.fn() }) }));
vi.mock("@/lib/offline-queue", () => ({ getQueue: async () => [], dequeueMessage: vi.fn() }));
vi.mock("@/components/screen-container", () => ({ ScreenContainer: "ScreenContainer" }));
vi.mock("@/components/higgins-avatar", () => ({ HigginsAvatar: "HigginsAvatar" }));
vi.mock("@/components/language-switcher", () => ({ LanguageSwitcher: "LanguageSwitcher" }));
vi.mock("@/components/app-background", () => ({ AppBackground: "AppBackground" }));
vi.mock("@/components/typing-dots", () => ({ TypingDots: "TypingDots" }));
vi.mock("@/components/voice-waveform", () => ({ VoiceWaveform: "VoiceWaveform" }));
vi.mock("../components/voice-waveform", () => ({ VoiceWaveform: "VoiceWaveform" }));
vi.mock("@/components/voice-memo-card", () => ({ VoiceMemoCard: "VoiceMemoCard" }));
vi.mock("@/components/delegation-tracker", () => ({ DelegationTracker: "DelegationTracker" }));
vi.mock("@/components/command-task-status", () => ({ CommandTaskStatus: "CommandTaskStatus" }));
import ChatScreen from "../app/(tabs)/chat";

function render() { h.cursor = 0; return ChatScreen() as any; }
async function settle() {
  for (let i = 0; i < 20; i++) { for (const effect of h.effects.splice(0)) effect(); await Promise.resolve(); }
}
function nodes(tree: any, predicate: (n: any) => boolean): any[] {
  if (!tree || typeof tree !== "object") return [];
  const found = predicate(tree) ? [tree] : [];
  return [...found, ...[tree.props?.children].flat(Infinity).flatMap(child => nodes(child, predicate))];
}
function control(tree: any, label: string) { const node = nodes(tree, n => n.props?.accessibilityLabel === label)[0]; expect(node, label).toBeTruthy(); return node.props; }
function list(tree: any) { return nodes(tree, n => n.type === "FlatList")[0].props; }
function modal(tree: any) { return nodes(tree, n => n.type === "Modal")[0].props; }
function buttonText(tree: any, text: string) { return nodes(tree, n => n.type === "Pressable" && JSON.stringify(n.props.children).includes(text))[0]?.props; }
async function mount() { render(); await settle(); const tree = render(); await settle(); return tree; }
function deferred<T = any>() { let resolve!: (value: T) => void; let reject!: (e: Error) => void; const promise = new Promise<T>((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function player() { return { play: vi.fn(), pause: vi.fn(), remove: vi.fn(), setPlaybackRate: vi.fn(), addListener: vi.fn() }; }
const pdf = { url: "https://fixture.invalid/p.pdf", fileName: "synthetic.pdf", sizeBytes: 12, higginsResponse: "Document gelezen" };

beforeEach(() => {
  h.cleanups.forEach(fn => fn?.()); vi.useFakeTimers(); vi.clearAllMocks();
  h.slots = []; h.cursor = 0; h.effects = []; h.cleanups = []; h.owner = "owner-a"; h.records = []; h.platform = "web"; h.params = {}; h.data.clear();
  h.setParams.mockImplementation((patch: any) => { h.params = { ...h.params, ...patch }; });
  h.reducedMotion = false; vi.stubGlobal("window", { matchMedia: () => ({ get matches() { return h.reducedMotion; }, addEventListener: vi.fn(), removeEventListener: vi.fn() }) }); h.animationLoop.mockImplementation(() => ({ start: vi.fn(), stop: vi.fn() })); h.storageRead.mockReset().mockImplementation(async (key: string) => h.data.get(key) ?? null);
  h.authGeneration = 0; h.sessionEpoch = 0; h.language = "nl"; h.authListeners.clear(); h.sessionListeners.clear(); h.info.mockResolvedValue({ exists: true, size: 7 });
  for (const name of ["speak", "uploadPdf", "generatePdf", "exportChat", "transcribe", "transcribeMeeting"]) h.mutations[name] = vi.fn();
  h.fetch.mockResolvedValue({ ok: true, json: async () => ({ mcCloudReachable: true }) }); vi.stubGlobal("fetch", h.fetch);
  h.picker.mockResolvedValue({ canceled: true }); h.audioMode.mockResolvedValue(undefined); h.readNative.mockResolvedValue("Zml4dHVyZQ=="); h.permissions.mockResolvedValue({ granted: true });
  h.createPlayer.mockImplementation(() => player()); h.recorder = { uri: "file:///synthetic.m4a", isRecording: false, prepareToRecordAsync: vi.fn(), record: vi.fn(), stop: vi.fn() };
  h.enqueue.mockResolvedValue({ requestId: "fixture_request_a", owner: "owner-a" }); h.advance.mockResolvedValue({ state: "completed", response: { reply: "Synthetisch antwoord" } });
});
afterEach(() => { h.cleanups.forEach(fn => fn?.()); h.cleanups = []; vi.useRealTimers(); vi.unstubAllGlobals(); });

async function pickPdf() {
  const file = new File(["%PDF-1.7 synthetic"], "synthetic.pdf", { type: "application/pdf" });
  h.picker.mockResolvedValue({ canceled: false, assets: [{ uri: "blob:synthetic", name: file.name, mimeType: file.type, size: file.size, file }] });
}

describe("existing ChatScreen media handlers — isolated storage/transport/device boundaries", () => {
  it("prefills a local Tower draft without an MC owner but still refuses to send it", async () => {
    h.owner = undefined; h.params = { prefill: "Vraag over Executive Office: " };
    await mount(); let tree = render();
    expect(control(tree, "Bericht").value).toBe("Vraag over Executive Office: ");
    expect(h.params.prefill).toBeUndefined();
    await control(tree, "Verzenden").onPress();
    expect(h.enqueue).not.toHaveBeenCalled(); expect(h.advance).not.toHaveBeenCalled();
    for (const mutation of Object.values(h.mutations)) expect(mutation).not.toHaveBeenCalled();
  });
  it("consumes the Tower route before a fresh owner-bound screen can replay it", async () => {
    h.params = { prefill: "Vraag over Executive Office: " }; await mount(); render();
    expect(h.setParams).toHaveBeenCalledWith({ prefill: undefined });
    h.cleanups.forEach(fn => fn?.()); h.slots = []; h.effects = []; h.cleanups = []; h.owner = "owner-b";
    await mount(); expect(control(render(), "Bericht").value).toBe("");
  });
  it("accepts a deliberate new identical Tower entry after the previous route was consumed", async () => {
    h.params = { prefill: "Vraag over Executive Office: " }; await mount(); render(); await settle();
    control(render(), "Bericht").onChangeText("edited local draft"); render(); await settle();
    h.params = { prefill: "Vraag over Executive Office: " }; render(); await settle();
    expect(control(render(), "Bericht").value).toBe("Vraag over Executive Office: "); expect(h.enqueue).not.toHaveBeenCalled();
  });
  it("uploads real synthetic web File bytes without calling the native legacy reader", async () => {
    h.readNative.mockRejectedValue(new Error("NATIVE_READER_UNAVAILABLE_ON_WEB")); await pickPdf(); h.mutations.uploadPdf.mockResolvedValue(pdf);
    const tree = await mount(); await control(tree, "Bijlage").onPress();
    expect(h.readNative).not.toHaveBeenCalled(); expect(h.mutations.uploadPdf).toHaveBeenCalledTimes(1);
    expect(h.mutations.uploadPdf.mock.calls[0][0].base64).toBe(Buffer.from("%PDF-1.7 synthetic").toString("base64"));
    expect(list(render()).data).toEqual(expect.arrayContaining([expect.objectContaining({ type: "pdf", pdfFileName: "synthetic.pdf" })]));
  });
  it("clears a draft on owner switch and visibly gates personal actions without an owner", async () => {
    let tree = await mount(); control(tree, "Bericht").onChangeText("private draft A"); h.owner = "owner-b"; render(); await settle(); tree = render();
    expect(control(tree, "Bericht").value).toBe(""); h.owner = undefined; render(); await settle(); tree = render();
    control(tree, "Bericht").onChangeText("test"); tree = render(); await control(tree, "Verzenden").onPress();
    tree = render(); expect(nodes(tree, n => n.type === "CommandTaskStatus").some(n => n.props.record.failure === "auth")).toBe(true); expect(h.enqueue).not.toHaveBeenCalled();
  });
  it("does not inject a late upload result or overwrite the new owner's persisted history", async () => {
    const pending = deferred(); await pickPdf(); h.mutations.uploadPdf.mockReturnValue(pending.promise); let tree = await mount(); const work = control(tree, "Bijlage").onPress(); await settle();
    h.owner = "owner-b"; render(); await settle(); pending.resolve(pdf); await work;
    tree = render(); expect(list(tree).data.some((m: any) => m.pdfUrl)).toBe(false); expect([...h.data.entries()].filter(([k]) => k.includes("owner-b")).some(([, v]) => v.includes("synthetic.pdf"))).toBe(false);
  });
  it("retains a concurrent command reply while upload finishes", async () => {
    const pending = deferred(); await pickPdf(); h.mutations.uploadPdf.mockReturnValue(pending.promise); const tree = await mount(); const work = control(tree, "Bijlage").onPress(); await settle();
    h.records = [{ owner: "owner-a", requestId: "concurrent_request", state: "completed", createdAt: Date.now(), displayText: "new message", input: { message: "new message" }, response: { reply: "new reply" } }];
    render(); await settle(); pending.resolve(pdf); await work;
    expect(list(render()).data.map((m: any) => m.content)).toEqual(expect.arrayContaining(["new reply", "Document gelezen"]));
  });
  it("invalidates a late TTS response when Stop is pressed during generation", async () => {
    const pending = deferred(); h.mutations.speak.mockReturnValue(pending.promise); const tree = await mount(); const item = list(tree).data[0];
    const bubble = list(tree).renderItem({ item }); const work = control(bubble, "Afspelen").onPress();
    const next = render(); await control(list(next).renderItem({ item }), "Stoppen").onPress(); pending.resolve({ success: true, audioBase64: "Zml4dHVyZQ==" }); await work;
    expect(h.createPlayer).not.toHaveBeenCalled();
  });
  it.each(["owner", "unmount"])("does not play a late TTS response after %s", async reason => {
    const pending = deferred(); h.mutations.speak.mockReturnValue(pending.promise); const tree = await mount(); const work = control(list(tree).renderItem({ item: list(tree).data[0] }), "Afspelen").onPress();
    if (reason === "owner") { h.owner = "owner-b"; render(); await settle(); } else h.cleanups.forEach(fn => fn?.());
    pending.resolve({ success: true, audioBase64: "Zml4dHVyZQ==" }); await work; expect(h.createPlayer).not.toHaveBeenCalled();
  });
  it("never makes a failed meeting a successful sendable summary", async () => {
    h.platform = "ios"; h.mutations.transcribeMeeting.mockRejectedValue(new Error("fixture failure")); let tree = await mount();
    await control(tree, "Vergadering").onPress(); tree = render(); await control(tree, "Stop vergadering").onPress(); tree = render();
    expect(nodes(tree, n => n.props?.onPress && JSON.stringify(n.props.children).includes("Stuur samenvatting"))).toHaveLength(0);
    expect(JSON.stringify(modal(tree).children)).not.toContain("Vergadering verwerkt"); expect(h.enqueue).not.toHaveBeenCalled();
  });
  it("restores an existing open journal proposal after remount without posting", async () => {
    h.records = [{ owner: "owner-a", requestId: "proposal_request", createdAt: Date.now(), state: "completed", displayText: "task", input: { message: "task" }, response: { reply: "Voorstel", pendingDelegation: { targetAgent: "Higgins", targetDepartment: null, taskDescription: "bestaande taak", confidence: 0.8 } } }];
    await mount(); const tree = render(); const item = list(tree).data.find((m: any) => m.id === "proposal_request_reply");
    expect(JSON.stringify(list(tree).renderItem({ item }))).toContain("Akkoord"); expect(h.enqueue).not.toHaveBeenCalled();
  });
  it("keeps Tower prefill on entry but never reapplies it to another owner", async () => {
    h.params = { prefill: "Tower teamvraag" }; await mount(); expect(control(render(), "Bericht").value).toBe("Tower teamvraag");
    h.owner = "owner-b"; render(); await settle(); expect(control(render(), "Bericht").value).toBe("");
  });
  it.each(["owner", "unmount"])("ignores late PDF generation after %s", async reason => {
    const pending = deferred(); h.mutations.generatePdf.mockReturnValue(pending.promise); const tree = await mount();
    const work = buttonText(tree, "📄").onPress(); await settle();
    if (reason === "owner") { h.owner = "owner-b"; render(); await settle(); } else h.cleanups.forEach(fn => fn?.());
    pending.resolve(pdf); await work; expect(list(render()).data.some((m: any) => m.pdfUrl)).toBe(false);
  });
  it("does not open a late export for a new owner", async () => {
    const pending = deferred(); h.mutations.exportChat.mockReturnValue(pending.promise); const tree = await mount(); const work = control(tree, "Export").onPress(); await settle();
    h.owner = "owner-b"; render(); await settle(); pending.resolve(pdf); await work; expect(h.open).not.toHaveBeenCalled();
  });
  it("invalidates late exports immediately on logout before the owner polling hook rerenders", async () => {
    const pending = deferred(); h.mutations.exportChat.mockReturnValue(pending.promise);
    const tree = await mount(); const work = control(tree, "Export").onPress(); await settle();
    h.authGeneration++;
    pending.resolve(pdf); await work;
    expect(h.open).not.toHaveBeenCalled();
  });
  it.each(["owner", "unmount"])("does not copy a late memo transcript into input after %s", async reason => {
    h.platform = "ios"; const pending = deferred(); h.mutations.transcribe.mockReturnValue(pending.promise); let tree = await mount();
    await control(tree, "Spraakmemo").onPress(); tree = render(); const work = control(tree, "Spraakmemo").onPress(); await settle(); expect(h.mutations.transcribe).toHaveBeenCalledTimes(1);
    if (reason === "owner") { h.owner = "owner-b"; render(); await settle(); } else h.cleanups.forEach(fn => fn?.());
    pending.resolve({ text: "private transcript A" }); await work; tree = render(); expect(control(tree, "Bericht").value).toBe("");
    expect(list(tree).data.some((m: any) => m.content === "private transcript A")).toBe(false);
  });
  it("does not replace a draft edited during memo transcription", async () => {
    h.platform = "ios"; const pending = deferred(); h.mutations.transcribe.mockReturnValue(pending.promise); let tree = await mount();
    await control(tree, "Spraakmemo").onPress(); tree = render(); const work = control(tree, "Spraakmemo").onPress(); await settle();
    control(render(), "Bericht").onChangeText("new draft"); pending.resolve({ text: "transcript" }); await work;
    expect(control(render(), "Bericht").value).toBe("new draft"); expect(list(render()).data.some((m: any) => m.content === "transcript")).toBe(true);
  });
  it.each(["owner", "unmount"])("does not expose a late meeting result after %s", async reason => {
    h.platform = "ios"; const pending = deferred(); h.mutations.transcribeMeeting.mockReturnValue(pending.promise); let tree = await mount();
    await control(tree, "Vergadering").onPress(); tree = render(); const work = control(tree, "Stop vergadering").onPress(); await settle();
    if (reason === "owner") { h.owner = "owner-b"; render(); await settle(); } else h.cleanups.forEach(fn => fn?.());
    pending.resolve({ transcript: "private meeting A", summary: "private summary A" }); await work; tree = render();
    expect(JSON.stringify(modal(tree).children)).not.toContain("private summary A"); expect(h.enqueue).not.toHaveBeenCalled();
  });
  it("closes successful meeting results and clears their send button on owner switch", async () => {
    h.platform = "ios"; h.mutations.transcribeMeeting.mockResolvedValue({ transcript: "meeting", summary: "summary" }); let tree = await mount();
    await control(tree, "Vergadering").onPress(); tree = render(); await control(tree, "Stop vergadering").onPress(); tree = render(); expect(modal(tree).visible).toBe(true);
    h.owner = "owner-b"; render(); await settle(); tree = render(); expect(modal(tree).visible).toBe(false); expect(buttonText(tree, "Stuur samenvatting")).toBeUndefined();
  });
  it("handles denied microphone permission without starting either recorder", async () => {
    h.platform = "ios"; h.permissions.mockResolvedValue({ granted: false }); const tree = await mount(); await control(tree, "Spraakmemo").onPress();
    expect(h.recorder.prepareToRecordAsync).not.toHaveBeenCalled(); expect(h.recorder.record).not.toHaveBeenCalled();
    expect(nodes(render(), n => n.type === "CommandTaskStatus").some(n => n.props.record.failure === "forbidden")).toBe(true);
  });
  it("blocks simultaneous memo and meeting starts", async () => {
    h.platform = "ios"; const pending = deferred(); h.recorder.prepareToRecordAsync.mockReturnValue(pending.promise); const tree = await mount();
    const work = control(tree, "Spraakmemo").onPress(); await settle(); await control(tree, "Vergadering").onPress(); pending.resolve(undefined); await work;
    expect(h.recorder.prepareToRecordAsync).toHaveBeenCalledTimes(1); expect(h.recorder.record).toHaveBeenCalledTimes(1);
  });
  it("only plays the latest TTS request when responses arrive out of order", async () => {
    const a = deferred(); const b = deferred(); h.mutations.speak.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise); let tree = await mount(); const item = list(tree).data[0];
    const workA = control(list(tree).renderItem({ item }), "Afspelen").onPress(); await settle(); tree = render();
    const workB = control(list(tree).renderItem({ item: { ...item, id: "different-message" } }), "Afspelen").onPress(); await settle();
    b.resolve({ success: true, audioBase64: "bmV3" }); await workB; a.resolve({ success: true, audioBase64: "b2xk" }); await workA;
    expect(h.createPlayer).toHaveBeenCalledTimes(1); expect(h.createPlayer).toHaveBeenCalledWith("data:audio/mpeg;base64,bmV3");
  });
  it("preserves attachment metadata in persistence and existing PDF component identity", async () => {
    await pickPdf(); h.mutations.uploadPdf.mockResolvedValue({ ...pdf, delegationTaskId: "existing-task", assignedAgent: "Higgins", pageCount: 3 }); let tree = await mount(); await control(tree, "Bijlage").onPress();
    tree = render(); const item = list(tree).data.find((m: any) => m.type === "pdf"); const cardA = list(tree).renderItem({ item }).props.children[1];
    control(tree, "Bericht").onChangeText("typing"); const cardB = list(render()).renderItem({ item }).props.children[1]; expect(cardB.type).toBe(cardA.type);
    await vi.waitFor(() => expect(JSON.parse(h.data.get("higgins_chat_history_v3:owner-a")!)).toEqual(expect.arrayContaining([expect.objectContaining({ pdfFileName: "synthetic.pdf", pageCount: 3, assignedAgent: "Higgins", delegationTaskId: "existing-task" })])));
  });
  it("persists local rejection so an existing proposal does not reopen on remount", async () => {
    h.records = [{ owner: "owner-a", requestId: "proposal_request", createdAt: Date.now(), state: "completed", displayText: "task", input: { message: "task" }, response: { reply: "Voorstel", pendingDelegation: { targetAgent: "Higgins", targetDepartment: null, taskDescription: "bestaande taak", confidence: 0.8 } } }];
    await mount(); let tree = render(); let item = list(tree).data.find((m: any) => m.id === "proposal_request_reply"); buttonText(list(tree).renderItem({ item }), "Nee").onPress(); await settle();
    h.cleanups.forEach(fn => fn?.()); h.slots = []; h.effects = []; h.cleanups = []; await mount(); tree = render(); item = list(tree).data.find((m: any) => m.id === "proposal_request_reply");
    expect(buttonText(list(tree).renderItem({ item }), "Akkoord")).toBeUndefined(); expect(h.enqueue).not.toHaveBeenCalled();
  });
  it("does not reopen a proposal already represented by a durable confirmation record", async () => {
    const createdAt = Date.now();
    h.records = [{ owner: "owner-a", requestId: "proposal_request", createdAt, state: "completed", displayText: "task", input: { message: "task" }, response: { reply: "Voorstel", pendingDelegation: { targetAgent: "Higgins", targetDepartment: null, taskDescription: "bestaande taak", confidence: 0.8 } } },
      { owner: "owner-a", requestId: "confirmation_request", createdAt: createdAt + 1, state: "blocked", displayText: "Akkoord", input: { message: "__confirm__", confirmDelegation: { targetAgent: "Higgins", taskDescription: "bestaande taak" } } }];
    await mount(); const tree = render(); const item = list(tree).data.find((m: any) => m.id === "proposal_request_reply");
    expect(buttonText(list(tree).renderItem({ item }), "Akkoord")).toBeUndefined(); expect(h.enqueue).not.toHaveBeenCalled();
  });
  it("sends only the successful meeting summary through the existing command route", async () => {
    h.platform = "ios"; h.mutations.transcribeMeeting.mockResolvedValue({ transcript: "full private transcript", summary: "summary only" }); let tree = await mount();
    await control(tree, "Vergadering").onPress(); tree = render(); await control(tree, "Stop vergadering").onPress(); tree = render(); await buttonText(tree, "Stuur samenvatting").onPress();
    expect(h.enqueue).toHaveBeenCalledTimes(1); expect(h.enqueue.mock.calls[0][0].message).toContain("summary only"); expect(h.enqueue.mock.calls[0][0].message).not.toContain("full private transcript");
  });
  it("an old TTS completion listener cannot clear the current player", async () => {
    h.mutations.speak.mockResolvedValue({ success: true, audioBase64: "Zml4dHVyZQ==" }); let tree = await mount(); const item = list(tree).data[0];
    await control(list(tree).renderItem({ item }), "Afspelen").onPress(); const first = h.createPlayer.mock.results[0].value;
    tree = render(); await control(list(tree).renderItem({ item: { ...item, id: "second-message" } }), "Afspelen").onPress(); const second = h.createPlayer.mock.results[1].value;
    first.addListener.mock.calls[0][1]({ didJustFinish: true });
    tree = render(); await control(list(tree).renderItem({ item: { ...item, id: "second-message" } }), "Stoppen").onPress(); expect(second.pause).toHaveBeenCalledTimes(1);
  });
  it.each(["owner", "unmount"])("real memo component ignores late audio mode completion after %s", async reason => {
    const { VoiceMemoCard } = await vi.importActual<typeof import("../components/voice-memo-card")>("../components/voice-memo-card");
    const pending = deferred(); h.audioMode.mockReturnValue(pending.promise); let active = true;
    h.cursor = 0; const tree = VoiceMemoCard({ audioUri: "file:///fixture.m4a", duration: 2, isActive: () => active,
      labels: { voiceMemo: "Spraakmemo", voiceMemoDuration: "Duur", voiceMemoTranscript: "Transcript" } }); await settle();
    const work = control(tree, "Spraakmemo").onPress();
    if (reason === "owner") active = false; else h.cleanups.forEach(fn => fn?.());
    pending.resolve(undefined); await work; expect(h.createPlayer).not.toHaveBeenCalled();
  });
  it.each(["http://127.0.0.1/a.pdf", "javascript:alert(1)", "/api/private.pdf", "https://u:p@files.invalid/a.pdf", "https://localhost/a.pdf"])("rejects unsafe upload response %s without opening", async url => {
    await pickPdf(); h.mutations.uploadPdf.mockResolvedValue({ ...pdf, url }); const tree = await mount(); await control(tree, "Bijlage").onPress();
    expect(list(render()).data.some((m: any) => m.type === "pdf")).toBe(false); expect(h.open).not.toHaveBeenCalled();
  });
  it("normalizes only new MC storage responses and preserves routing/share metadata into library import", async () => {
    const proposal = { targetAgent: "Higgins", taskDescription: "Review", confidence: 0.8 };
    await pickPdf(); h.mutations.uploadPdf.mockResolvedValue({ ...pdf, url: "/manus-storage/fixture.pdf", pendingDocDelegation: proposal, shareUrl: "https://manus.im/share/fixture", analysisTaskId: "analysis-existing" });
    const tree = await mount(); await control(tree, "Bijlage").onPress(); await settle();
    const item = list(render()).data.find((m: any) => m.type === "pdf");
    expect(item).toMatchObject({ pdfUrl: "https://higgins-dash-bbdpujw2.manus.space/manus-storage/fixture.pdf", pendingDocDelegation: proposal, shareUrl: "https://manus.im/share/fixture", analysisTaskId: "analysis-existing" });
    const { documentsFromChat } = await import("../lib/document-library");
    await vi.waitFor(() => expect(documentsFromChat(h.data.get("higgins_chat_history_v3:owner-a")!)[0]).toMatchObject({ pendingDocDelegation: proposal, analysisTaskId: "analysis-existing", shareUrl: "https://manus.im/share/fixture" }));
    expect(h.enqueue).not.toHaveBeenCalled(); expect(h.advance).not.toHaveBeenCalled();
  });
  it.each(["name", "mime", "signature"])("rejects invalid PDF %s before upload or optimistic message", async kind => {
    const file = new File([kind === "signature" ? "not a PDF" : "%PDF-1.7 fixture"], kind === "name" ? "fixture.txt" : "fixture.pdf", { type: kind === "mime" ? "text/plain" : "application/pdf" });
    h.picker.mockResolvedValue({ canceled: false, assets: [{ uri: "blob:fixture", name: file.name, mimeType: file.type, size: file.size, file }] });
    h.mutations.uploadPdf.mockResolvedValue(pdf); const tree = await mount(); await control(tree, "Bijlage").onPress();
    expect(h.mutations.uploadPdf).not.toHaveBeenCalled(); expect(list(render()).data.some((m: any) => m.role === "user")).toBe(false);
  });
  it("claims attachment single-flight before the picker resolves and releases on cancel", async () => {
    const pending = deferred(); h.picker.mockReturnValueOnce(pending.promise); const tree = await mount(); const first = control(tree, "Bijlage").onPress(); const second = control(tree, "Bijlage").onPress();
    await settle(); expect(h.picker).toHaveBeenCalledTimes(1); pending.resolve({ canceled: true }); await Promise.all([first, second]);
    await pickPdf(); h.mutations.uploadPdf.mockResolvedValue(pdf); await control(render(), "Bijlage").onPress(); expect(h.mutations.uploadPdf).toHaveBeenCalledTimes(1);
  });
  it("keeps distinct attachment identities across batches in one millisecond", async () => {
    await pickPdf(); h.mutations.uploadPdf.mockResolvedValue(pdf); const tree = await mount(); await control(tree, "Bijlage").onPress(); await control(render(), "Bijlage").onPress();
    const attachments = list(render()).data.filter((m: any) => m.type === "pdf"); expect(attachments).toHaveLength(2); expect(new Set(attachments.map((m: any) => m.id)).size).toBe(2);
  });
  it("rejects eleven PDFs before reading or sending", async () => {
    await pickPdf(); const picked = await h.picker(); h.picker.mockResolvedValue({ canceled: false, assets: Array(11).fill(picked.assets[0]) }); const tree = await mount(); await control(tree, "Bijlage").onPress(); expect(h.mutations.uploadPdf).not.toHaveBeenCalled();
  });
  it.each(["http://127.0.0.1/a.pdf", "javascript:fixture", "/api/private.pdf"])("validates export response %s before Linking", async url => {
    h.mutations.exportChat.mockResolvedValue({ ...pdf, url }); const tree = await mount(); await control(tree, "Export").onPress(); expect(h.open).not.toHaveBeenCalled();
  });
  it("normalizes valid relative MC export without CC rebinding", async () => {
    h.mutations.exportChat.mockResolvedValue({ ...pdf, url: "/manus-storage/export.pdf" }); const tree = await mount(); await control(tree, "Export").onPress(); expect(h.open).toHaveBeenCalledWith("https://higgins-dash-bbdpujw2.manus.space/manus-storage/export.pdf");
  });
  it.each(["/manus-storage/legacy.pdf", "/api/private.pdf", "http://127.0.0.1/a.pdf", "javascript:fixture"])("real restored PdfCard never opens unproven URL %s", async pdfUrl => {
    h.data.set("higgins_chat_history_v3:owner-a", JSON.stringify([{ id: "legacy-doc", role: "assistant", type: "pdf", content: "legacy metadata", pdfUrl, pdfFileName: "legacy.pdf", timestamp: new Date().toISOString() }]));
    const tree = await mount(); const item = list(tree).data[0]; const card = list(tree).renderItem({ item }).props.children[1]; h.cursor = h.slots.length; const renderedCard = card.type(card.props); await nodes(renderedCard, n => n.type === "Pressable")[0].props.onPress(); expect(h.open).not.toHaveBeenCalled();
  });
  it.each(["auth", "mc"])("stops already-active TTS synchronously on %s change without owner rerender", async source => {
    h.mutations.speak.mockResolvedValue({ success: true, audioBase64: "Zml4dHVyZQ==" }); const tree = await mount(); await control(list(tree).renderItem({ item: list(tree).data[0] }), "Afspelen").onPress(); const active = h.createPlayer.mock.results[0].value;
    if (source === "auth") { h.authGeneration++; h.authListeners.forEach(fn => fn()); } else { h.sessionEpoch++; h.sessionListeners.forEach(fn => fn()); }
    expect(active.pause).toHaveBeenCalledTimes(1); expect(active.remove).toHaveBeenCalledTimes(1);
  });
  it.each(["auth", "mc"])("real active memo stops immediately on %s invalidation", async source => {
    const { VoiceMemoCard } = await vi.importActual<typeof import("../components/voice-memo-card")>("../components/voice-memo-card"); h.cursor = 0;
    const tree = VoiceMemoCard({ audioUri: "file:///fixture.m4a", duration: 2, isActive: () => true, labels: { voiceMemo: "Spraakmemo", voiceMemoDuration: "Duur", voiceMemoTranscript: "Transcript" } }); await settle(); await control(tree, "Spraakmemo").onPress(); const active = h.createPlayer.mock.results[0].value;
    if (source === "auth") { h.authGeneration++; h.authListeners.forEach(fn => fn()); } else { h.sessionEpoch++; h.sessionListeners.forEach(fn => fn()); }
    expect(active.pause).toHaveBeenCalledTimes(1); expect(active.remove).toHaveBeenCalledTimes(1);
  });
  it.each(["memo", "meeting"])("preflights oversized %s recording before full native base64 read", async kind => {
    h.platform = "ios"; h.info.mockResolvedValue({ exists: true, size: 10 * 1024 * 1024 + 1 }); const tree = await mount(); await control(tree, kind === "memo" ? "Spraakmemo" : "Vergadering").onPress();
    await control(render(), kind === "memo" ? "Spraakmemo" : "Stop vergadering").onPress(); expect(h.info).toHaveBeenCalled(); expect(h.readNative).not.toHaveBeenCalled(); expect(h.mutations.transcribe).not.toHaveBeenCalled(); expect(h.mutations.transcribeMeeting).not.toHaveBeenCalled();
  });

  it.each(["http://127.0.0.1/a.pdf", "/api/private.pdf", "custom:fixture"])("rejects generated PDF URL %s before creating a document message", async url => {
    h.mutations.generatePdf.mockResolvedValue({ ...pdf, url }); const tree = await mount(); await buttonText(tree, "📄").onPress(); expect(list(render()).data.some((m: any) => m.type === "pdf")).toBe(false);
  });
  it("keeps a new generated MC-relative PDF openable through the real PdfCard handler", async () => {
    h.mutations.generatePdf.mockResolvedValue({ ...pdf, url: "/manus-storage/generated.pdf" }); const tree = await mount(); await buttonText(tree, "📄").onPress(); const item = list(render()).data.find((m: any) => m.type === "pdf");
    const card = list(render()).renderItem({ item }).props.children[1]; h.cursor = h.slots.length; const renderedCard = card.type(card.props); await control(renderedCard, "PDF openen").onPress(); expect(h.open).toHaveBeenCalledWith("https://higgins-dash-bbdpujw2.manus.space/manus-storage/generated.pdf");
  });
  it("does not replay export or generation while an uncertain first mutation remains pending", async () => {
    const exporting = deferred(); const generating = deferred(); h.mutations.exportChat.mockReturnValue(exporting.promise); h.mutations.generatePdf.mockReturnValue(generating.promise); const tree = await mount();
    const exportA = control(tree, "Export").onPress(); const exportB = control(tree, "Export").onPress(); const generateA = buttonText(tree, "📄").onPress(); const generateB = buttonText(tree, "📄").onPress(); await settle();
    expect(h.mutations.exportChat).toHaveBeenCalledTimes(1); expect(h.mutations.generatePdf).toHaveBeenCalledTimes(1); exporting.reject(new Error("timeout")); generating.reject(new Error("timeout")); await Promise.all([exportA, exportB, generateA, generateB]);
    expect(h.mutations.exportChat).toHaveBeenCalledTimes(1); expect(h.mutations.generatePdf).toHaveBeenCalledTimes(1);
  });
  it("retains analysis task identity after the existing PDF tracker completes", async () => {
    await pickPdf(); h.mutations.uploadPdf.mockResolvedValue({ ...pdf, delegationTaskId: "analysis-task" }); const tree = await mount(); await control(tree, "Bijlage").onPress(); const item = list(render()).data.find((m: any) => m.type === "pdf");
    const card = list(render()).renderItem({ item }).props.children[1]; card.props.onComplete("completed fixture"); await settle();
    expect(list(render()).data.find((m: any) => m.type === "pdf")).toMatchObject({ analysisTaskId: "analysis-task", delegationTaskId: undefined });
  });
  it.each(["auth", "mc"])("blocks stale upload, generation, export and playback callbacks immediately after %s change", async source => {
    await pickPdf(); const tree = await mount(); const bubble = list(tree).renderItem({ item: list(tree).data[0] });
    if (source === "auth") { h.authGeneration++; h.authListeners.forEach(fn => fn()); } else { h.sessionEpoch++; h.sessionListeners.forEach(fn => fn()); }
    await control(tree, "Bijlage").onPress(); await buttonText(tree, "📄").onPress(); await control(tree, "Export").onPress(); await control(bubble, "Afspelen").onPress();
    expect(h.picker).not.toHaveBeenCalled(); for (const name of ["uploadPdf", "generatePdf", "exportChat", "speak"]) expect(h.mutations[name]).not.toHaveBeenCalled();
  });
  it.each(["auth", "mc"])("clears meeting timer and stops both local recorders immediately on %s change", async source => {
    h.platform = "ios"; const tree = await mount(); await control(tree, "Vergadering").onPress(); render(); await settle(); await vi.advanceTimersByTimeAsync(2000); const timerCount = vi.getTimerCount();
    if (source === "auth") { h.authGeneration++; h.authListeners.forEach(fn => fn()); } else { h.sessionEpoch++; h.sessionListeners.forEach(fn => fn()); }
    expect(h.recorder.stop).toHaveBeenCalledTimes(2); expect(vi.getTimerCount()).toBeLessThan(timerCount); expect(h.mutations.transcribeMeeting).not.toHaveBeenCalled(); expect(h.advance).not.toHaveBeenCalled();
  });
  it.each(["de", "en"])("localizes existing PDF, close, inline buttons and their 44px targets in %s", async language => {
    h.language = language; h.records = [{ owner: "owner-a", requestId: "localized-proposal", createdAt: Date.now(), state: "completed", displayText: "task", input: { message: "task" }, response: { reply: "Proposal", pendingDelegation: { targetAgent: "Higgins", targetDepartment: null, taskDescription: "task", confidence: 0.8 } } }];
    await mount(); const tree = render(); const generate = control(tree, language === "de" ? "PDF erstellen" : "Generate PDF"); expect(generate.accessibilityRole).toBe("button"); expect(generate.style({ pressed: false })[0]).toMatchObject({ width: 44, height: 44 });
    const close = control(tree, language === "de" ? "Schließen" : "Close"); expect(close.style).toMatchObject({ width: 44, height: 44 });
    const item = list(tree).data.find((m: any) => m.id === "localized-proposal_reply"); const bubble = list(tree).renderItem({ item });
    const confirm = control(bubble, language === "de" ? "Delegation bestätigen" : "Confirm delegation"); const reject = control(bubble, language === "de" ? "Vorschlag ablehnen" : "Reject proposal");
    expect(confirm.style({ pressed: false })[0]).toMatchObject({ minHeight: 44, minWidth: 44 }); expect(reject.style({ pressed: false })[0]).toMatchObject({ minHeight: 44, minWidth: 44 }); expect(JSON.stringify(bubble)).not.toContain("Akkoord");
  });
  it("accepts exactly ten valid PDFs and rejects an oversized PDF without reading", async () => {
    await pickPdf(); const picked = await h.picker(); h.picker.mockResolvedValue({ canceled: false, assets: Array(10).fill(picked.assets[0]) }); h.mutations.uploadPdf.mockResolvedValue(pdf); const tree = await mount(); await control(tree, "Bijlage").onPress(); expect(h.mutations.uploadPdf).toHaveBeenCalledTimes(10);
    const read = vi.fn(); h.picker.mockResolvedValue({ canceled: false, assets: [{ uri: "blob:oversized", name: "large.pdf", mimeType: "application/pdf", size: 10 * 1024 * 1024 + 1, file: { arrayBuffer: read } }] }); await control(render(), "Bijlage").onPress(); expect(read).not.toHaveBeenCalled(); expect(h.mutations.uploadPdf).toHaveBeenCalledTimes(10);
  });
  it.each([{ exists: false }, { exists: true }, { exists: true, size: 0 }, { exists: true, size: Infinity }])("fails closed before reading recording metadata %j", async info => {
    h.platform = "ios"; h.info.mockResolvedValue(info); const tree = await mount(); await control(tree, "Spraakmemo").onPress(); await control(render(), "Spraakmemo").onPress(); expect(h.readNative).not.toHaveBeenCalled(); expect(h.mutations.transcribe).not.toHaveBeenCalled();
  });
  it("checks decoded recording size before transcription even if file metadata understated it", async () => {
    h.platform = "ios"; h.readNative.mockResolvedValue("A".repeat(4 * Math.ceil((10 * 1024 * 1024 + 1) / 3))); const tree = await mount(); await control(tree, "Spraakmemo").onPress(); await control(render(), "Spraakmemo").onPress(); expect(h.readNative).toHaveBeenCalledTimes(1); expect(h.mutations.transcribe).not.toHaveBeenCalled();
  });

  it("claims local legacy-chat adoption before awaiting and prevents stale marker writes", async () => {
    const legacy = JSON.stringify([{ id: "private-legacy", role: "assistant", content: "private old", timestamp: new Date().toISOString() }]); h.data.set("higgins_chat_history_v2", legacy); await mount(); const tree = render(); const pending = deferred<string>();
    h.storageRead.mockImplementation(async (key: string) => key === "higgins_chat_history_v2" ? pending.promise : h.data.get(key) ?? null);
    const adopt = buttonText(tree, "Oude lokale chat overnemen"); const first = adopt.onPress(); const second = adopt.onPress(); await settle();
    expect(h.storageRead.mock.calls.filter(([key]) => key === "@higgins_legacy_chat_owner_v1")).toHaveLength(2); // one mount availability read, one adoption
    h.authGeneration++; h.authListeners.forEach(fn => fn()); pending.resolve(legacy); await Promise.all([first, second]);
    expect(h.data.has("@higgins_legacy_chat_owner_v1")).toBe(false); expect(h.data.has("@higgins_legacy_chat_imported_v1")).toBe(false); expect(list(render()).data.some((m: any) => m.id === "private-legacy")).toBe(false);
  });
  it("reduced motion prevents continuous memo and meeting pulses", async () => {
    h.platform = "ios"; h.reducedMotion = true; await mount(); h.recorder.isRecording = true; render(); await settle(); h.recorder.isRecording = false; render(); await settle(); await control(render(), "Vergadering").onPress(); render(); await settle(); expect(h.animationLoop).not.toHaveBeenCalled();
  });

  it("single-flights successful explicit adoption and retains legacy PDF metadata without opening", async () => {
    const legacy = JSON.stringify([{ id: "legacy-preserved", role: "assistant", type: "pdf", content: "legacy", pdfUrl: "/manus-storage/legacy.pdf", pdfFileName: "old.pdf", timestamp: new Date().toISOString(), analysisTaskId: "old-analysis", pendingDocDelegation: { targetAgent: "Higgins", taskDescription: "Review" } }]);
    h.data.set("higgins_chat_history_v2", legacy); await mount(); const tree = render(); const pending = deferred<string>(); h.storageRead.mockImplementation(async (key: string) => key === "higgins_chat_history_v2" ? pending.promise : h.data.get(key) ?? null);
    const adopt = buttonText(tree, "Oude lokale chat overnemen"); const first = adopt.onPress(); const second = adopt.onPress(); await settle(); pending.resolve(legacy); await Promise.all([first, second]);
    expect(h.storageRead.mock.calls.filter(([key]) => key === "higgins_chat_history_v2")).toHaveLength(2); expect(list(render()).data.find((m: any) => m.id === "legacy-preserved")).toMatchObject({ analysisTaskId: "old-analysis", pendingDocDelegation: { targetAgent: "Higgins", taskDescription: "Review" } }); expect(h.open).not.toHaveBeenCalled(); expect(h.enqueue).not.toHaveBeenCalled(); expect(h.data.get("higgins_chat_history_v2")).toBe(legacy);
  });
  it("real PDF-card metadata meets 4.5:1 contrast on its white background", async () => {
    await pickPdf(); h.mutations.uploadPdf.mockResolvedValue(pdf); const tree = await mount(); await control(tree, "Bijlage").onPress(); const item = list(render()).data.find((m: any) => m.type === "pdf"); const card = list(render()).renderItem({ item }).props.children[1]; h.cursor = h.slots.length; const renderedCard = card.type(card.props);
    const metadata = nodes(renderedCard, n => n.type === "Text" && JSON.stringify(n.props.children).includes("PDF ·"))[0]; expect(metadata.props.style.color).toBe("#666666");
    const linear = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    expect(1.05 / (linear(0x66 / 255) + 0.05)).toBeGreaterThanOrEqual(4.5); expect(renderedCard.props.style.backgroundColor).toBe("#FFFFFF");
  });

});
