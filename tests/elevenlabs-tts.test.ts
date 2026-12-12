import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Replace the config module BEFORE adapter import: never read a process provider
// key. The value below is a public non-credential fixture and never leaves memory.
const config = vi.hoisted(() => ({ elevenLabsApiKey: "synthetic-not-a-provider-key" }));
vi.mock("../server/_core/env", () => ({ ENV: config }));
import { generateSpeech, isTTSAvailable } from "../server/tts-service";

let providerFetch: ReturnType<typeof vi.fn<typeof fetch>>;
beforeEach(() => {
  config.elevenLabsApiKey = "synthetic-not-a-provider-key";
  providerFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected provider fixture call"));
  vi.stubGlobal("fetch", providerFetch);
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("real ElevenLabs TTS adapter — provider fetch SIMULATED", () => {
  it("uses the real Higgins voice profile, serializes the request and returns fixture audio bytes", async () => {
    const audio = new Uint8Array([73, 68, 51, 0, 1]);
    providerFetch.mockResolvedValue(new Response(audio, { headers: { "content-type": "audio/mpeg" } }));
    const result = await generateSpeech({ agentName: "Higgins", text: "Synthetische test" });
    expect(providerFetch).toHaveBeenCalledTimes(1);
    const [url, init] = providerFetch.mock.calls[0];
    expect(url).toBe("https://api.elevenlabs.io/v1/text-to-speech/2EiwWnXFnvU5JabPnv8n");
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers)).toEqual(new Headers({
      "xi-api-key": "synthetic-not-a-provider-key", "Content-Type": "application/json", "Accept": "audio/mpeg",
    }));
    expect(JSON.parse(init?.body as string)).toEqual({
      text: "Synthetische test", model_id: "eleven_multilingual_v2", output_format: "mp3_44100_128",
      voice_settings: { stability: 0.75, similarity_boost: 0.80, style: 0.30, use_speaker_boost: true },
    });
    expect(result).toEqual({ success: true, contentType: "audio/mpeg", audioBuffer: Buffer.from(audio) });
    expect(isTTSAvailable()).toBe(true);
  });

  it("uses the real alternate voice and requested output format, truncating text at the adapter limit", async () => {
    providerFetch.mockResolvedValue(new Response(new Uint8Array([1, 2])));
    expect((await generateSpeech({ agentName: "Nathalie", text: "a".repeat(5_001), outputFormat: "mp3_22050_32" })).success).toBe(true);
    const [url, init] = providerFetch.mock.calls[0];
    expect(url).toBe("https://api.elevenlabs.io/v1/text-to-speech/21m00Tcm4TlvDq8ikWAM");
    expect(JSON.parse(init?.body as string)).toMatchObject({ text: "a".repeat(5_000), output_format: "mp3_22050_32" });
  });

  it("rejects missing provider config before any request", async () => {
    config.elevenLabsApiKey = "";
    expect(isTTSAvailable()).toBe(false);
    expect(await generateSpeech({ agentName: "Higgins", text: "fixture" })).toEqual({ success: false, error: "ELEVENLABS_API_KEY not configured" });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it.each(["", "   "])("rejects empty text %j without a provider call", async text => {
    expect(await generateSpeech({ agentName: "Higgins", text })).toEqual({ success: false, error: "No text provided" });
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it("reports a simulated provider quota rejection without a second request", async () => {
    providerFetch.mockResolvedValue(new Response("synthetic quota response", { status: 429 }));
    expect(await generateSpeech({ agentName: "Higgins", text: "fixture" })).toEqual({ success: false, error: "Eleven Labs API error 429: synthetic quota response" });
    expect(providerFetch).toHaveBeenCalledTimes(1);
  });

  it("reports a simulated transport failure without retrying", async () => {
    providerFetch.mockRejectedValue(new TypeError("synthetic offline failure"));
    expect(await generateSpeech({ agentName: "Higgins", text: "fixture" })).toEqual({ success: false, error: "TTS request failed: synthetic offline failure" });
    expect(providerFetch).toHaveBeenCalledTimes(1);
  });
});
