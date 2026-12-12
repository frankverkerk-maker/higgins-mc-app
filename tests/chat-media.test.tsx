import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { File } from "node:buffer";

// Exercise the real screen handlers without mounting Expo, a device or a server.
const h = vi.hoisted(() => {
  const state = {
    slots: [] as any[], cursor: 0, effects: [] as Array<() => void>, cleanups: [] as Array<(() => void) | undefined>,
    owner: "owner-a" as string | undefined, records: [] as any[], platform: "web", params: {} as any,
    authGeneration: 0,
    data: new Map<string, string>(), mutations: {} as Record<string, ReturnType<typeof vi.fn>>,
    picker: vi.fn(), readNative: vi.fn(), createPlayer: vi.fn(), audioMode: vi.fn(), alert: vi.fn(), open: vi.fn(),
    enqueue: vi.fn(), advance: vi.fn(), fetch: vi.fn(), permissions: vi.fn(), recorder: {} as any,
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
  StyleSheet: { create: (s: any) => s }, Linking: { openURL: (...a: any[]) => h.open(...a) }, Alert: { alert: (...a: any[]) => h.alert(...a) },
  useWindowDimensions: () => ({ width: 375 }), Animated: { View: "AnimatedView", Value: class { stopAnimation() {} setValue() {} },
    loop: () => ({ start() {} }), sequence: () => ({}), timing: () => ({}) },
}));
vi.mock("@react-native-async-storage/async-storage", () => ({ default: {
  getItem: async (key: string) => h.data.get(key) ?? null,
  setItem: async (key: string, value: string) => { h.data.set(key, value); },
} }));
vi.mock("expo-audio", () => ({
  useAudioRecorder: () => h.recorder, useAudioRecorderState: () => ({ isRecording: !!h.recorder.isRecording }), RecordingPresets: { HIGH_QUALITY: {} },
  requestRecordingPermissionsAsync: () => h.permissions(), setAudioModeAsync: (...a: any[]) => h.audioMode(...a),
  createAudioPlayer: (...a: any[]) => h.createPlayer(...a),
}));
vi.mock("expo-file-system/legacy", () => ({ readAsStringAsync: (...a: any[]) => h.readNative(...a), EncodingType: { Base64: "base64" }, cacheDirectory: null }));
vi.mock("expo-document-picker", () => ({ getDocumentAsync: () => h.picker() }));
vi.mock("expo-haptics", () => ({ impactAsync: vi.fn(), notificationAsync: vi.fn(), ImpactFeedbackStyle: {}, NotificationFeedbackType: {} }));
vi.mock("expo-notifications", () => ({ getPermissionsAsync: async () => ({ granted: false }), scheduleNotificationAsync: vi.fn() }));
vi.mock("expo-router", () => ({ useFocusEffect: () => {}, useLocalSearchParams: () => h.params }));
vi.mock("@/constants/oauth", () => ({ getApiBaseUrl: () => "https://fixture.invalid" }));
vi.mock("@/lib/command-task-client", async () => await import("../lib/command-task-client"));
vi.mock("@/lib/picked-file", async () => await import("../lib/picked-file"));
vi.mock("@/lib/_core/auth", () => ({ getAuthGeneration: () => h.authGeneration }));
vi.mock("@/lib/trpc", () => ({ trpc: { higgins: new Proxy({}, { get: (_, name: string) => ({ useMutation: () => ({ mutateAsync: h.mutations[name] }) }) }) } }));
vi.mock("@/lib/language-provider", () => ({ useLanguage: () => ({ language: "nl", t: { chat: {
  sendButton: "Verzenden", placeholder: "Bericht", uploadButton: "Bijlage", exportChat: "Export", speakerPlay: "Afspelen", speakerStop: "Stoppen", voiceMemo: "Spraakmemo", meetingButton: "Vergadering", meetingBannerStop: "Stop vergadering", meetingModalTitle: "Vergadering verwerkt", meetingModalSubtitle: "Geanalyseerd", meetingModalSendToChat: "Stuur samenvatting",
} } }) }));
vi.mock("@/lib/chat-unread-provider", () => ({ useChatUnread: () => ({ setChatActive: () => {}, notifyReply: () => {} }) }));
vi.mock("@/lib/command-task-runtime", () => ({ commandSession: async () => ({ owner: h.owner }), commandTasks: {
  enqueue: (...a: any[]) => h.enqueue(...a), advance: (...a: any[]) => h.advance(...a),
} }));
vi.mock("@/hooks/use-command-tasks", () => ({ useCommandTasks: () => ({ owner: h.owner, records: h.records, reconnect: vi.fn() }) }));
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
  for (let i = 0; i < 8; i++) { for (const effect of h.effects.splice(0)) effect(); await Promise.resolve(); }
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
  h.authGeneration = 0;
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
});
