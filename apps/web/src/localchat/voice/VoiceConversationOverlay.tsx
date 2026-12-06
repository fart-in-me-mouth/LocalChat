import {
  getEnvironmentSpeechStatus,
  getEnvironmentSpeechStreamUrl,
  openSpeechStream,
  requireCloudSpeechKey,
  transcribeCloudPcm,
  transcribeEnvironmentPcm,
} from "@t3tools/client-runtime/voice-input";
import {
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  type SpeechStreamText,
  type SpeechTranscriptionOptions,
} from "@t3tools/contracts";
import { resolveSpeechVocabulary } from "@t3tools/shared/speech";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  AlertCircleIcon,
  ExternalLinkIcon,
  HandIcon,
  MicIcon,
  MicOffIcon,
  PauseIcon,
  PhoneOffIcon,
  PlayIcon,
  RotateCcwIcon,
  SendHorizontalIcon,
  SlidersHorizontalIcon,
  Volume2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "~/components/ui/popover";
import { Spinner } from "~/components/ui/spinner";
import { useClientSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { readAppleSpeechLocales, resolveAppleSpeechLocale } from "~/speech/appleSpeech";
import { chooseRecordingMicrophone } from "~/speech/browserMicrophones";
import workletUrl from "~/speech/pcmWorklet.ts?worker&url";
import { requestMicrophone } from "~/speech/requestMicrophone";
import { runEnvironmentSpeech } from "~/speech/runEnvironmentSpeech";
import { useVoiceTranscriptionDestination } from "~/speech/useEnvironmentSpeechInput";
import { bindAudioGrant } from "~/speech/voiceConsent";
import { MAX_TTS_RATE, MIN_TTS_RATE, useReadAloud } from "./tts";

export interface VoiceConversationMessage {
  readonly id: string;
  readonly text: string;
  readonly streaming: boolean;
}

export interface VoiceConversationOverlayProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly isAssistantWorking: boolean;
  readonly latestAssistantMessage?: VoiceConversationMessage | null | undefined;
  readonly onSendTranscript: (text: string) => void;
  readonly onInterruptAssistant?: (() => void) | undefined;
}

type VoiceLoopPhase =
  | "idle"
  | "connecting"
  | "listening"
  | "transcribing"
  | "thinking"
  | "speaking"
  | "error";

type ActiveSttBackend =
  | "local-stream"
  | "local-batch"
  | "cloud-batch"
  | "apple-speech"
  | "browser-speech"
  | "none";

interface BrowserSpeechRecognitionAlternative {
  readonly transcript: string;
}

interface BrowserSpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: BrowserSpeechRecognitionAlternative | undefined;
}

interface BrowserSpeechRecognitionEvent {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    readonly [index: number]: BrowserSpeechRecognitionResult | undefined;
  };
}

interface BrowserSpeechRecognitionErrorEvent {
  readonly error: string;
}

interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type BrowserSpeechRecognitionCtor = new () => BrowserSpeechRecognition;

type OpenSpeechStreamHandle = ReturnType<typeof openSpeechStream>;

interface CaptureResources {
  readonly abortController: AbortController;
  readonly stream: MediaStream;
  readonly audioContext: AudioContext;
  readonly analyser: AnalyserNode;
  readonly worklet: AudioWorkletNode | null;
  readonly rafIdRef: { current: number | null };
  readonly pcmChunks: Float32Array<ArrayBuffer>[];
  readonly speechStream: OpenSpeechStreamHandle | null;
  readonly browserRecognition: BrowserSpeechRecognition | null;
  readonly backend: ActiveSttBackend;
  readonly waitForWorkletStop: () => Promise<void>;
  readonly getBrowserTranscript: () => string;
  readonly finalizeBatch: (pcm: Uint8Array, signal: AbortSignal) => Promise<string>;
}

const SILENCE_ENDPOINT_MS = 1_800;
const SPEECH_RMS_THRESHOLD = 0.045;
const BAR_IDS = [
  "bar-0",
  "bar-1",
  "bar-2",
  "bar-3",
  "bar-4",
  "bar-5",
  "bar-6",
  "bar-7",
  "bar-8",
  "bar-9",
  "bar-10",
  "bar-11",
] as const;
const BAR_COUNT = BAR_IDS.length;
const SPEED_PRESETS = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0] as const;

function getBrowserSpeechRecognitionCtor(): BrowserSpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const win = window as Window & {
    SpeechRecognition?: BrowserSpeechRecognitionCtor;
    webkitSpeechRecognition?: BrowserSpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function concatFloat32ToBytes(chunks: ReadonlyArray<Float32Array<ArrayBuffer>>): Uint8Array {
  let totalBytes = 0;
  for (const chunk of chunks) totalBytes += chunk.byteLength;
  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength), offset);
    offset += chunk.byteLength;
  }
  return out;
}

function combineStreamText(preview: SpeechStreamText): string {
  const parts = [preview.committed.trim(), preview.tentative.trim()].filter(Boolean);
  return parts.join(" ").trim();
}

export function VoiceConversationOverlay(props: VoiceConversationOverlayProps) {
  if (!props.open) return null;
  return <VoiceConversationSession {...props} />;
}

function VoiceConversationSession({
  onOpenChange,
  isAssistantWorking,
  latestAssistantMessage = null,
  onSendTranscript,
  onInterruptAssistant,
}: VoiceConversationOverlayProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const tts = useReadAloud();
  const destination = useVoiceTranscriptionDestination();
  const clientSettings = useClientSettings();

  const [phase, setPhase] = useState<VoiceLoopPhase>(() =>
    isAssistantWorking ? "thinking" : "connecting",
  );
  const [backend, setBackend] = useState<ActiveSttBackend>("none");
  const [muted, setMuted] = useState(false);
  const [autoListen, setAutoListen] = useState(true);
  const [audioLevel, setAudioLevel] = useState(0);
  const [barLevels, setBarLevels] = useState<ReadonlyArray<number>>(() =>
    Array.from({ length: BAR_COUNT }, () => 0.12),
  );
  const [silenceProgress, setSilenceProgress] = useState(0);
  const [hasSpeech, setHasSpeech] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState("");
  const [lastUserTranscript, setLastUserTranscript] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [setupHint, setSetupHint] = useState<string | null>(null);

  const captureRef = useRef<CaptureResources | null>(null);
  const sessionTokenRef = useRef(0);
  const finalizingRef = useRef(false);
  const mutedRef = useRef(muted);
  const autoListenRef = useRef(autoListen);
  const openRef = useRef(true);
  const isAssistantWorkingRef = useRef(isAssistantWorking);
  const phaseRef = useRef<VoiceLoopPhase>(phase);
  const lastSpokenMessageIdRef = useRef<string | null>(latestAssistantMessage?.id ?? null);
  const awaitingReplyRef = useRef(false);
  const hasSpeechRef = useRef(false);
  const lastSpeechAtRef = useRef<number>(0);
  const liveTranscriptRef = useRef("");
  const prevWorkingRef = useRef(isAssistantWorking);
  const latestPropsRef = useRef({
    onSendTranscript,
    onInterruptAssistant,
    destination,
    clientSettings,
    tts,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps imperative audio/STT callbacks aligned with the latest rendered props and controls.
  useEffect(() => {
    mutedRef.current = muted;
    autoListenRef.current = autoListen;
    isAssistantWorkingRef.current = isAssistantWorking;
    phaseRef.current = phase;
    latestPropsRef.current = {
      onSendTranscript,
      onInterruptAssistant,
      destination,
      clientSettings,
      tts,
    };
  });

  const releaseCapture = useStableCallback((abortStream = true) => {
    const active = captureRef.current;
    captureRef.current = null;
    if (!active) return;
    if (active.rafIdRef.current !== null) {
      window.cancelAnimationFrame(active.rafIdRef.current);
      active.rafIdRef.current = null;
    }
    if (abortStream) {
      active.abortController.abort();
      active.speechStream?.cancel();
      try {
        active.browserRecognition?.abort();
      } catch {
        // Ignore already-stopped recognition instances.
      }
    }
    try {
      active.worklet?.disconnect();
      active.worklet?.port.close();
    } catch {
      // Ignore already-disconnected worklet.
    }
    try {
      active.analyser.disconnect();
    } catch {
      // Ignore already-disconnected analyser.
    }
    for (const track of active.stream.getTracks()) {
      track.stop();
    }
    void active.audioContext.close().catch(() => undefined);
    setAudioLevel(0);
    setSilenceProgress(0);
    setBarLevels(Array.from({ length: BAR_COUNT }, () => 0.12));
  });

  const buildTranscriptionOptions = (): SpeechTranscriptionOptions => {
    const settings = latestPropsRef.current.clientSettings;
    const { speechCustomWords } = resolveSpeechVocabulary({
      personal: settings.speechCustomWords,
      project: [],
      hints: [],
    });
    return {
      ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      speechLanguage: settings.speechLanguage,
      speechTranslateToEnglish: settings.speechTranslateToEnglish,
      speechCustomWords,
      speechRemoveFillerWords: settings.speechRemoveFillerWords,
      speechSilenceFiltering: settings.speechSilenceFiltering,
    };
  };

  const startListeningRef = useRef<() => Promise<void>>(async () => {});

  const finalizeUtterance = useStableCallback(async () => {
    const active = captureRef.current;
    if (!active || finalizingRef.current || !openRef.current) return;
    finalizingRef.current = true;
    const runToken = sessionTokenRef.current;

    if (active.rafIdRef.current !== null) {
      window.cancelAnimationFrame(active.rafIdRef.current);
      active.rafIdRef.current = null;
    }
    setPhase("transcribing");
    setSilenceProgress(0);
    setAudioLevel(0);

    let transcript = "";
    try {
      if (active.backend === "browser-speech") {
        try {
          active.browserRecognition?.stop();
        } catch {
          // Ignore stop errors if already ended.
        }
        await new Promise((resolve) => window.setTimeout(resolve, 180));
        transcript = active.getBrowserTranscript().trim() || liveTranscriptRef.current.trim();
      } else if (active.backend === "local-stream" && active.speechStream) {
        await active.waitForWorkletStop();
        transcript = (await active.speechStream.finish()).trim();
      } else {
        await active.waitForWorkletStop();
        const pcmBytes = concatFloat32ToBytes(active.pcmChunks);
        if (pcmBytes.byteLength > 0) {
          transcript = (await active.finalizeBatch(pcmBytes, active.abortController.signal)).trim();
        }
      }
    } catch (error) {
      if (runToken === sessionTokenRef.current && openRef.current) {
        const fallback = liveTranscriptRef.current.trim();
        if (fallback.length > 0) {
          transcript = fallback;
        } else {
          releaseCapture(true);
          finalizingRef.current = false;
          setErrorMessage(
            error instanceof Error && error.message
              ? error.message
              : gt`Could not transcribe speech. Check Voice settings and try again.`,
          );
          setPhase("error");
          return;
        }
      }
    }

    releaseCapture(false);
    finalizingRef.current = false;

    if (runToken !== sessionTokenRef.current || !openRef.current) return;

    hasSpeechRef.current = false;
    setHasSpeech(false);
    liveTranscriptRef.current = "";
    setLiveTranscript("");

    if (!transcript) {
      if (autoListenRef.current && !isAssistantWorkingRef.current) {
        void startListeningRef.current();
      } else {
        setPhase("idle");
      }
      return;
    }

    setLastUserTranscript(transcript);
    awaitingReplyRef.current = true;
    setPhase("thinking");
    latestPropsRef.current.onSendTranscript(transcript);
  });

  const startListening = useStableCallback(async () => {
    if (!openRef.current) return;
    releaseCapture(true);
    finalizingRef.current = false;
    const runToken = ++sessionTokenRef.current;

    setErrorMessage(null);
    setSetupHint(null);
    setPhase("connecting");
    setLiveTranscript("");
    liveTranscriptRef.current = "";
    setHasSpeech(false);
    hasSpeechRef.current = false;
    lastSpeechAtRef.current = 0;
    setSilenceProgress(0);

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setBackend("none");
      setErrorMessage(
        gt`Microphone access is unavailable in this browser. Open Voice settings to check audio permissions.`,
      );
      setPhase("error");
      return;
    }

    const abortController = new AbortController();
    const { signal } = abortController;
    const { destination: dest, clientSettings: settings } = latestPropsRef.current;
    const options = buildTranscriptionOptions();
    const hasAudioConsent = dest.grantId ? bindAudioGrant(dest.grantId) : () => false;

    // 1. Open microphone stream (honoring saved mic preference, falling back to { audio: true }).
    let stream: MediaStream;
    try {
      const microphoneId = await chooseRecordingMicrophone().catch(() => "");
      stream = await requestMicrophone(microphoneId, signal);
    } catch (error) {
      if (runToken !== sessionTokenRef.current || !openRef.current) return;
      setBackend("none");
      setErrorMessage(
        error instanceof Error && error.message
          ? error.message
          : gt`Microphone permission was denied. Allow microphone access or review Voice settings.`,
      );
      setPhase("error");
      return;
    }

    if (runToken !== sessionTokenRef.current || !openRef.current) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    for (const track of stream.getAudioTracks()) {
      track.enabled = !mutedRef.current;
    }

    // 2. Build AudioContext + AnalyserNode for live ring/waveform & silence endpointing.
    let audioContext: AudioContext;
    let analyser: AnalyserNode;
    let source: MediaStreamAudioSourceNode;
    try {
      audioContext = new AudioContext();
      source = audioContext.createMediaStreamSource(stream);
      analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.78;
      source.connect(analyser);
      await audioContext.resume();
    } catch {
      for (const track of stream.getTracks()) track.stop();
      if (runToken !== sessionTokenRef.current || !openRef.current) return;
      setErrorMessage(gt`Could not initialize microphone audio analyzer.`);
      setPhase("error");
      return;
    }

    if (runToken !== sessionTokenRef.current || !openRef.current) {
      for (const track of stream.getTracks()) track.stop();
      void audioContext.close().catch(() => undefined);
      return;
    }

    // 3. Negotiate real STT backend (app's exact protocol first, browser SpeechRecognition fallback second).
    let chosenBackend: ActiveSttBackend = "none";
    let speechStream: OpenSpeechStreamHandle | null = null;
    let browserRecognition: BrowserSpeechRecognition | null = null;
    let browserCommitted = "";
    let browserInterim = "";
    let finalizeBatch: (pcm: Uint8Array, sig: AbortSignal) => Promise<string> = async () => "";
    let hintText: string | null = null;

    const canUseWorklet = typeof AudioWorkletNode !== "undefined";

    if (canUseWorklet && dest.grantId && dest.prepared && dest.cloudProvider) {
      try {
        await runEnvironmentSpeech(requireCloudSpeechKey(dest.prepared, dest.cloudProvider), {
          signal,
        });
        chosenBackend = "cloud-batch";
        const prepared = dest.prepared;
        const provider = dest.cloudProvider;
        const cloudModel = dest.cloudModel;
        finalizeBatch = async (pcm, sig) => {
          const result = await runEnvironmentSpeech(
            transcribeCloudPcm(prepared, provider, pcm, options, hasAudioConsent, cloudModel),
            { signal: sig },
          );
          return result.text;
        };
      } catch {
        hintText = gt`Cloud voice key needs setup in Voice settings.`;
      }
    } else if (
      canUseWorklet &&
      dest.grantId &&
      dest.onDevice &&
      window.desktopBridge?.appleSpeech
    ) {
      const appleSpeech = window.desktopBridge.appleSpeech;
      const system = window.desktopBridge.getPreferredSystemLanguages?.() ?? [];
      const locale =
        resolveAppleSpeechLocale(readAppleSpeechLocales(), options.speechLanguage, system) ??
        navigator.language;
      try {
        const preparedLocale = await appleSpeech.prepare(locale);
        if (preparedLocale.ok) {
          chosenBackend = "apple-speech";
          const resolvedLocale = preparedLocale.value;
          finalizeBatch = async (pcm) => {
            const result = await appleSpeech.transcribe({ locale: resolvedLocale, pcm });
            return result.ok ? result.value : "";
          };
        }
      } catch {
        hintText = gt`Apple Speech is unavailable. Check Voice settings.`;
      }
    } else if (canUseWorklet && dest.grantId && dest.prepared) {
      const prepared = dest.prepared;
      try {
        const status = await runEnvironmentSpeech(getEnvironmentSpeechStatus(prepared), { signal });
        if (status.supported && status.state !== "missing-model") {
          const canStream =
            (status.supportsStreaming && settings.speechStreaming) ||
            (!status.supportsStreaming && status.supportsBufferedStreaming === true);
          if (canStream) {
            const streamUrl = await runEnvironmentSpeech(getEnvironmentSpeechStreamUrl(prepared), {
              signal,
            });
            speechStream = openSpeechStream({
              url: streamUrl,
              options,
              signal,
              canSend: hasAudioConsent,
              onText: (preview) => {
                if (runToken !== sessionTokenRef.current) return;
                const combined = combineStreamText(preview);
                if (combined) {
                  liveTranscriptRef.current = combined;
                  setLiveTranscript(combined);
                  hasSpeechRef.current = true;
                  setHasSpeech(true);
                  lastSpeechAtRef.current = Date.now();
                }
              },
              onError: () => {
                // Handled on finish if stream drops.
              },
            });
            chosenBackend = "local-stream";
          } else {
            chosenBackend = "local-batch";
            finalizeBatch = async (pcm, sig) => {
              const result = await runEnvironmentSpeech(
                transcribeEnvironmentPcm(prepared, pcm, options, hasAudioConsent),
                { signal: sig },
              );
              return result.text;
            };
          }
        } else if (status.supported && status.state === "missing-model") {
          hintText = gt`Local speech model not downloaded yet. Download one in Voice settings for private offline voice.`;
        }
      } catch {
        hintText = gt`Local speech service could not be reached. Check Voice settings.`;
      }
    } else {
      hintText = gt`Configure local voice transcription in Voice settings for offline speech-to-text.`;
    }

    if (runToken !== sessionTokenRef.current || !openRef.current) {
      speechStream?.cancel();
      for (const track of stream.getTracks()) track.stop();
      void audioContext.close().catch(() => undefined);
      return;
    }

    // 4. Graceful fallback to browser SpeechRecognition / webkitSpeechRecognition.
    if (chosenBackend === "none") {
      const RecognitionCtor = getBrowserSpeechRecognitionCtor();
      if (RecognitionCtor) {
        try {
          const recognition = new RecognitionCtor();
          recognition.continuous = true;
          recognition.interimResults = true;
          recognition.lang =
            settings.speechLanguage && settings.speechLanguage !== "auto"
              ? settings.speechLanguage
              : navigator.language || "en-US";
          recognition.onresult = (event) => {
            if (runToken !== sessionTokenRef.current || mutedRef.current) return;
            let nextCommitted = "";
            let nextInterim = "";
            for (let i = 0; i < event.results.length; i++) {
              const result = event.results[i];
              const alt = result?.[0]?.transcript ?? "";
              if (!alt) continue;
              if (result?.isFinal) nextCommitted += `${alt} `;
              else nextInterim += alt;
            }
            browserCommitted = nextCommitted.trim();
            browserInterim = nextInterim.trim();
            const combined = [browserCommitted, browserInterim].filter(Boolean).join(" ").trim();
            if (combined) {
              liveTranscriptRef.current = combined;
              setLiveTranscript(combined);
              hasSpeechRef.current = true;
              setHasSpeech(true);
              lastSpeechAtRef.current = Date.now();
            }
          };
          recognition.onerror = (event) => {
            if (runToken !== sessionTokenRef.current) return;
            if (event.error === "no-speech" || event.error === "aborted") return;
            if (event.error === "not-allowed" || event.error === "service-not-allowed") {
              releaseCapture(true);
              setErrorMessage(
                gt`Speech recognition permission was blocked. Open Voice settings to set up local voice.`,
              );
              setPhase("error");
            }
          };
          recognition.start();
          browserRecognition = recognition;
          chosenBackend = "browser-speech";
        } catch {
          chosenBackend = "none";
        }
      }
    }

    if (chosenBackend === "none") {
      for (const track of stream.getTracks()) track.stop();
      void audioContext.close().catch(() => undefined);
      setBackend("none");
      setErrorMessage(
        hintText ??
          gt`Voice transcription is not ready yet. Open Voice settings to download a local speech model.`,
      );
      setPhase("error");
      return;
    }

    // 5. Attach PCM AudioWorklet when using the app's native/local/cloud STT pipeline.
    let worklet: AudioWorkletNode | null = null;
    const pcmChunks: Float32Array<ArrayBuffer>[] = [];
    let resolveWorkletStop: (() => void) | null = null;

    if (chosenBackend !== "browser-speech") {
      try {
        await audioContext.audioWorklet.addModule(workletUrl);
        if (runToken !== sessionTokenRef.current || !openRef.current) {
          speechStream?.cancel();
          for (const track of stream.getTracks()) track.stop();
          void audioContext.close().catch(() => undefined);
          return;
        }
        const node = new AudioWorkletNode(audioContext, "t3-pcm-capture", { channelCount: 1 });
        worklet = node;
        node.port.onmessage = ({
          data,
        }: MessageEvent<Float32Array<ArrayBuffer> | number | "stopped" | "limit">) => {
          if (runToken !== sessionTokenRef.current) return;
          if (data === "stopped") {
            resolveWorkletStop?.();
            resolveWorkletStop = null;
            return;
          }
          if (data === "limit") {
            void finalizeUtterance();
            return;
          }
          if (typeof data === "number") return;
          if (mutedRef.current) return;
          if (speechStream) {
            speechStream.feed(data);
          } else {
            pcmChunks.push(data);
          }
        };
        source.connect(node);
        node.connect(audioContext.destination);
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
        node.port.postMessage("start");
      } catch {
        speechStream?.cancel();
        for (const track of stream.getTracks()) track.stop();
        void audioContext.close().catch(() => undefined);
        setErrorMessage(
          gt`Could not start microphone audio capture. Check Voice settings and try again.`,
        );
        setPhase("error");
        return;
      }
    }

    const waitForWorkletStop = () => {
      if (!worklet) return Promise.resolve();
      const node = worklet;
      return new Promise<void>((resolve) => {
        const timeout = window.setTimeout(() => {
          resolveWorkletStop = null;
          resolve();
        }, 1_500);
        resolveWorkletStop = () => {
          window.clearTimeout(timeout);
          resolve();
        };
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
        node.port.postMessage("stop");
      });
    };

    const rafIdRef: { current: number | null } = { current: null };
    const resources: CaptureResources = {
      abortController,
      stream,
      audioContext,
      analyser,
      worklet,
      rafIdRef,
      pcmChunks,
      speechStream,
      browserRecognition,
      backend: chosenBackend,
      waitForWorkletStop,
      getBrowserTranscript: () => [browserCommitted, browserInterim].filter(Boolean).join(" "),
      finalizeBatch,
    };

    captureRef.current = resources;
    setBackend(chosenBackend);
    setSetupHint(chosenBackend === "browser-speech" ? hintText : null);
    setPhase("listening");

    // 6. Start live Web Audio AnalyserNode metering + 1.8s silence endpointing loop.
    const timeDomainData = new Uint8Array(analyser.fftSize);
    const freqData = new Uint8Array(analyser.frequencyBinCount);
    let smoothedLevel = 0;

    const tick = () => {
      if (runToken !== sessionTokenRef.current || captureRef.current !== resources) return;

      if (mutedRef.current) {
        smoothedLevel = smoothedLevel * 0.7;
        setAudioLevel(smoothedLevel);
        setBarLevels(Array.from({ length: BAR_COUNT }, () => 0.1));
        setSilenceProgress(0);
      } else {
        analyser.getByteTimeDomainData(timeDomainData);
        let sumSquares = 0;
        for (let i = 0; i < timeDomainData.length; i++) {
          const centered = ((timeDomainData[i] ?? 128) - 128) / 128;
          sumSquares += centered * centered;
        }
        const rms = Math.sqrt(sumSquares / timeDomainData.length);
        const normalized = Math.min(1, rms * 4.5);
        smoothedLevel = smoothedLevel * 0.65 + normalized * 0.35;
        setAudioLevel(smoothedLevel);

        analyser.getByteFrequencyData(freqData);
        const step = Math.max(1, Math.floor(freqData.length / BAR_COUNT));
        const nextBars: number[] = [];
        for (let b = 0; b < BAR_COUNT; b++) {
          let binSum = 0;
          for (let j = 0; j < step; j++) {
            binSum += freqData[b * step + j] ?? 0;
          }
          const avg = binSum / (step * 255);
          nextBars.push(Math.max(0.12, Math.min(1, avg * 1.65)));
        }
        setBarLevels(nextBars);

        const now = Date.now();
        if (rms >= SPEECH_RMS_THRESHOLD) {
          if (!hasSpeechRef.current) {
            hasSpeechRef.current = true;
            setHasSpeech(true);
          }
          lastSpeechAtRef.current = now;
          setSilenceProgress(0);
        } else if (hasSpeechRef.current && lastSpeechAtRef.current > 0) {
          const silentMs = now - lastSpeechAtRef.current;
          setSilenceProgress(Math.min(1, silentMs / SILENCE_ENDPOINT_MS));
          if (silentMs >= SILENCE_ENDPOINT_MS) {
            void finalizeUtterance();
            return;
          }
        }
      }

      rafIdRef.current = window.requestAnimationFrame(tick);
    };

    rafIdRef.current = window.requestAnimationFrame(tick);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Updates mutable ref to latest startListening callback for mutual recursion with finalizeUtterance.
  useEffect(() => {
    startListeningRef.current = startListening;
  }, [startListening]);

  const handleInterrupt = useStableCallback(() => {
    latestPropsRef.current.tts.stop();
    awaitingReplyRef.current = false;
    if (isAssistantWorkingRef.current) {
      latestPropsRef.current.onInterruptAssistant?.();
    }
    setMuted(false);
    void startListeningRef.current();
  });

  const handleToggleMute = () => {
    setMuted((prev) => {
      const next = !prev;
      mutedRef.current = next;
      const active = captureRef.current;
      if (active) {
        for (const track of active.stream.getAudioTracks()) {
          track.enabled = !next;
        }
      }
      if (!next && hasSpeechRef.current) {
        lastSpeechAtRef.current = Date.now();
      }
      return next;
    });
  };

  const handleToggleAutoListen = () => {
    setAutoListen((prev) => {
      const next = !prev;
      autoListenRef.current = next;
      if (next && phaseRef.current === "idle" && !isAssistantWorkingRef.current) {
        void startListeningRef.current();
      } else if (!next && phaseRef.current === "listening") {
        sessionTokenRef.current += 1;
        releaseCapture(true);
        setPhase("idle");
      }
      return next;
    });
  };

  const handleOpenVoiceSettings = () => {
    latestPropsRef.current.tts.stop();
    releaseCapture(true);
    onOpenChange(false);
    void navigate({ to: "/settings/voice" });
  };

  const handleClose = useStableCallback(() => {
    sessionTokenRef.current += 1;
    awaitingReplyRef.current = false;
    latestPropsRef.current.tts.stop();
    releaseCapture(true);
    setPhase("idle");
    onOpenChange(false);
  });

  // Mount / unmount lifecycle: starts listening when opened and guarantees mic/AudioContext/TTS cleanup on close.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Owns microphone, AudioContext, and TTS lifecycle while the overlay is mounted.
  useEffect(() => {
    openRef.current = true;
    if (!isAssistantWorkingRef.current && autoListenRef.current) {
      void startListeningRef.current();
    }

    return () => {
      openRef.current = false;
      sessionTokenRef.current += 1;
      latestPropsRef.current.tts.stop();
      releaseCapture(true);
    };
  }, [releaseCapture]);

  // Track assistant thinking -> finished -> automatic TTS playback -> resume listening loop.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronizes turn-based voice loop phases with assistant streaming and completion state.
  useEffect(() => {
    if (isAssistantWorking && phaseRef.current !== "thinking") {
      sessionTokenRef.current += 1;
      releaseCapture(true);
      latestPropsRef.current.tts.stop();
      setPhase("thinking");
    }

    const msg = latestAssistantMessage;
    const isNewCompletedReply =
      msg !== null &&
      !msg.streaming &&
      msg.text.trim().length > 0 &&
      msg.id !== lastSpokenMessageIdRef.current &&
      (awaitingReplyRef.current || prevWorkingRef.current || phaseRef.current === "thinking");

    if (isNewCompletedReply && msg) {
      lastSpokenMessageIdRef.current = msg.id;
      awaitingReplyRef.current = false;
      sessionTokenRef.current += 1;
      releaseCapture(true);

      const { tts: currentTts } = latestPropsRef.current;
      if (currentTts.supported) {
        setPhase("speaking");
        currentTts.speak(msg.id, msg.text, () => {
          if (!openRef.current) return;
          if (autoListenRef.current && !isAssistantWorkingRef.current) {
            void startListeningRef.current();
          } else {
            setPhase("idle");
          }
        });
      } else if (autoListenRef.current && !isAssistantWorking) {
        void startListeningRef.current();
      } else {
        setPhase("idle");
      }
      prevWorkingRef.current = isAssistantWorking;
      return;
    }

    // If the assistant stopped working without producing a new message (e.g., cancelled or failed turn), resume listening.
    if (
      prevWorkingRef.current &&
      !isAssistantWorking &&
      phaseRef.current === "thinking" &&
      (!msg || msg.id === lastSpokenMessageIdRef.current)
    ) {
      awaitingReplyRef.current = false;
      if (autoListenRef.current) {
        void startListeningRef.current();
      } else {
        setPhase("idle");
      }
    }

    prevWorkingRef.current = isAssistantWorking;
  }, [isAssistantWorking, latestAssistantMessage, releaseCapture]);

  // Global keyboard shortcuts while overlay is open: Space for barge-in interrupt, Escape to close.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Binds Escape and Space keyboard controls while the modal overlay is open.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        handleClose();
        return;
      }
      if (
        event.code === "Space" &&
        !event.repeat &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        const target = event.target as HTMLElement | null;
        const tag = target?.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target?.isContentEditable
        ) {
          return;
        }
        if (phaseRef.current === "speaking" || phaseRef.current === "thinking") {
          event.preventDefault();
          handleInterrupt();
        } else if (phaseRef.current === "idle") {
          event.preventDefault();
          void startListeningRef.current();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleClose, handleInterrupt]);

  const canSendNow = phase === "listening" && (hasSpeech || liveTranscript.trim().length > 0);
  const canInterrupt = phase === "speaking" || phase === "thinking";

  const statusText = (() => {
    switch (phase) {
      case "connecting":
        return gt`Connecting microphone…`;
      case "listening":
        if (muted) return gt`Microphone muted`;
        if (hasSpeech) return gt`Listening…`;
        return gt`Speak when ready`;
      case "transcribing":
        return gt`Transcribing…`;
      case "thinking":
        return gt`Thinking…`;
      case "speaking":
        return gt`Speaking…`;
      case "error":
        return gt`Voice unavailable`;
      case "idle":
        return gt`Paused`;
    }
  })();

  const backendBadge = (() => {
    switch (backend) {
      case "local-stream":
      case "local-batch":
        return gt`Local speech`;
      case "cloud-batch":
        return gt`Cloud speech`;
      case "apple-speech":
        return gt`On-device speech`;
      case "browser-speech":
        return gt`Browser speech`;
      case "none":
        return null;
    }
  })();

  const orbScale =
    phase === "listening" && !muted ? 1 + audioLevel * 0.28 : phase === "speaking" ? 1.06 : 1;

  const handleOrbClick = () => {
    if (canInterrupt) {
      handleInterrupt();
    } else if (phase === "listening" && canSendNow) {
      void finalizeUtterance();
    } else if (phase === "idle" || phase === "error") {
      void startListening();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={gt`Voice conversation`}
      className="fixed inset-0 z-50 flex flex-col bg-background/95 text-foreground backdrop-blur-md"
    >
      {/* Top Header */}
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border/60 px-6 py-4">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex size-2 rounded-full bg-primary" aria-hidden="true" />
          <h2 className="text-sm font-semibold tracking-tight">{gt`Voice conversation`}</h2>
          <span className="rounded-full border border-border/70 bg-muted/50 px-2 py-0.5 text-2xs font-medium text-muted-foreground">
            {gt`Turn-based`}
          </span>
          {backendBadge ? (
            <span className="hidden rounded-full bg-primary/10 px-2 py-0.5 text-2xs font-medium text-primary sm:inline-flex">
              {backendBadge}
            </span>
          ) : null}
        </div>

        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={gt`Close voice conversation`}
          onClick={handleClose}
        >
          <XIcon />
        </Button>
      </header>

      {/* Main Stage */}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 px-6 py-8">
        {/* Interactive Audio Orb */}
        <div className="relative flex items-center justify-center">
          {/* Reactive outer rings */}
          <div
            aria-hidden="true"
            style={{
              transform: `scale(${(orbScale + 0.16).toFixed(3)})`,
              opacity:
                phase === "listening" && !muted ? Math.min(0.45, 0.12 + audioLevel * 0.5) : 0.1,
            }}
            className={cn(
              "pointer-events-none absolute size-44 rounded-full transition-transform duration-100",
              phase === "speaking"
                ? "bg-primary/25 motion-safe:animate-pulse"
                : phase === "thinking"
                  ? "bg-warning/20 motion-safe:animate-pulse"
                  : phase === "error"
                    ? "bg-destructive/15"
                    : "bg-primary/25",
            )}
          />
          <div
            aria-hidden="true"
            style={{
              transform: `scale(${orbScale.toFixed(3)})`,
              opacity:
                phase === "listening" && !muted ? Math.min(0.65, 0.2 + audioLevel * 0.6) : 0.18,
            }}
            className={cn(
              "pointer-events-none absolute size-36 rounded-full border transition-transform duration-75",
              phase === "speaking"
                ? "border-primary/50 bg-primary/15"
                : phase === "thinking"
                  ? "border-warning/50 bg-warning/10"
                  : phase === "error"
                    ? "border-destructive/40 bg-destructive/10"
                    : "border-primary/40 bg-primary/10",
            )}
          />

          <button
            type="button"
            onClick={handleOrbClick}
            aria-label={
              canInterrupt
                ? gt`Interrupt and speak`
                : phase === "listening" && canSendNow
                  ? gt`Send now`
                  : gt`Start listening`
            }
            className={cn(
              "relative z-10 flex size-28 cursor-pointer flex-col items-center justify-center rounded-full border shadow-lg transition-all focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none active:scale-95",
              phase === "listening" && !muted
                ? "border-primary/60 bg-primary text-primary-foreground shadow-primary/20"
                : phase === "speaking"
                  ? "border-primary/50 bg-primary/90 text-primary-foreground shadow-primary/20"
                  : phase === "thinking" || phase === "transcribing" || phase === "connecting"
                    ? "border-border bg-card text-foreground"
                    : phase === "error"
                      ? "border-destructive/50 bg-destructive/10 text-destructive"
                      : "border-border bg-muted/60 text-muted-foreground hover:bg-muted",
            )}
          >
            {phase === "connecting" || phase === "transcribing" || phase === "thinking" ? (
              <Spinner size="md" />
            ) : phase === "speaking" ? (
              <Volume2Icon className="size-8 motion-safe:animate-pulse" />
            ) : phase === "error" ? (
              <AlertCircleIcon className="size-8" />
            ) : muted ? (
              <MicOffIcon className="size-8" />
            ) : (
              <MicIcon className="size-8" />
            )}
          </button>
        </div>

        {/* Live Audio Waveform Meter */}
        <div aria-hidden="true" className="flex h-8 items-center justify-center gap-1">
          {BAR_IDS.map((barId, barIdx) => {
            const value = barLevels[barIdx] ?? 0.12;
            const activeHeight =
              phase === "listening" && !muted
                ? Math.round(6 + value * 24)
                : phase === "speaking"
                  ? 10 + ((barIdx * 5) % 14)
                  : 6;
            return (
              <span
                key={barId}
                style={{ height: `${activeHeight}px` }}
                className={cn(
                  "w-1 rounded-full transition-[height] duration-75",
                  phase === "listening" && !muted
                    ? "bg-primary/80"
                    : phase === "speaking"
                      ? "bg-primary/60 motion-safe:animate-pulse"
                      : "bg-muted-foreground/30",
                )}
              />
            );
          })}
        </div>

        {/* Phase Status & Silence Endpointing Progress */}
        <div className="flex flex-col items-center gap-2 text-center">
          <p role="status" aria-live="polite" className="text-base font-medium text-foreground">
            {statusText}
          </p>

          {phase === "listening" && silenceProgress > 0.05 && !muted ? (
            <div className="flex items-center gap-2">
              <div className="h-1 w-28 overflow-hidden rounded-full bg-muted">
                <div
                  style={{ width: `${Math.round(silenceProgress * 100)}%` }}
                  className="h-full rounded-full bg-primary transition-[width] duration-75"
                />
              </div>
              <span className="text-2xs text-muted-foreground">{gt`Auto-sending…`}</span>
            </div>
          ) : canInterrupt ? (
            <p className="text-xs text-muted-foreground">
              {gt`Tap orb or press Space to interrupt`}
            </p>
          ) : null}
        </div>

        {/* Contextual Primary Action Pills */}
        <div className="flex flex-wrap items-center justify-center gap-2">
          {canSendNow ? (
            <Button type="button" size="sm" onClick={() => void finalizeUtterance()}>
              <SendHorizontalIcon />
              {gt`Send now`}
            </Button>
          ) : null}

          {canInterrupt ? (
            <Button type="button" size="sm" variant="outline" onClick={handleInterrupt}>
              <HandIcon />
              {gt`Interrupt`}
            </Button>
          ) : null}

          {phase === "idle" ? (
            <Button type="button" size="sm" onClick={() => void startListening()}>
              <MicIcon />
              {gt`Resume listening`}
            </Button>
          ) : null}
        </div>

        {/* Error Panel */}
        {phase === "error" && errorMessage ? (
          <div
            role="alert"
            className="flex max-w-md flex-col items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/8 p-4 text-center"
          >
            <p className="text-sm text-foreground">{errorMessage}</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => void startListening()}
              >
                <RotateCcwIcon />
                {gt`Try again`}
              </Button>
              <Button type="button" size="xs" onClick={handleOpenVoiceSettings}>
                <ExternalLinkIcon />
                {gt`Open Voice settings`}
              </Button>
            </div>
          </div>
        ) : null}

        {/* Live Transcript / Latest Reply Preview */}
        {phase !== "error" ? (
          <div className="w-full max-w-xl space-y-2.5">
            {liveTranscript || lastUserTranscript ? (
              <div className="rounded-xl border border-border/70 bg-card/80 px-4 py-3">
                <div className="mb-1 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                  {liveTranscript ? gt`Listening` : gt`You said`}
                </div>
                <p className="line-clamp-3 text-sm leading-relaxed text-foreground">
                  {liveTranscript || lastUserTranscript}
                </p>
              </div>
            ) : null}

            {(phase === "speaking" || phase === "thinking") &&
            latestAssistantMessage &&
            latestAssistantMessage.text.trim().length > 0 &&
            (phase === "speaking" || latestAssistantMessage.streaming) ? (
              <div className="rounded-xl border border-primary/25 bg-primary/5 px-4 py-3">
                <div className="mb-1 text-2xs font-medium tracking-wide text-primary uppercase">
                  {gt`Assistant`}
                </div>
                <p className="line-clamp-4 text-sm leading-relaxed text-foreground/90">
                  {latestAssistantMessage.text}
                </p>
              </div>
            ) : null}

            {setupHint ? (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
                <span className="min-w-0">{setupHint}</span>
                <Button
                  type="button"
                  size="xs"
                  variant="link"
                  onClick={handleOpenVoiceSettings}
                  className="shrink-0"
                >
                  {gt`Voice settings`}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Footer Controls */}
      <footer className="flex shrink-0 flex-wrap items-center justify-center gap-3 border-t border-border/60 bg-card/40 px-6 py-4">
        {/* Mute / Unmute Mic */}
        <Button
          type="button"
          size="sm"
          variant={muted ? "secondary" : "outline"}
          aria-pressed={muted}
          onClick={handleToggleMute}
          disabled={phase === "error"}
        >
          {muted ? <MicOffIcon /> : <MicIcon />}
          {muted ? gt`Unmute` : gt`Mute`}
        </Button>

        {/* Pause / Resume Auto-Listen */}
        <Button
          type="button"
          size="sm"
          variant={autoListen ? "outline" : "secondary"}
          aria-pressed={!autoListen}
          onClick={handleToggleAutoListen}
          disabled={phase === "error"}
        >
          {autoListen ? <PauseIcon /> : <PlayIcon />}
          {autoListen ? gt`Pause auto-listen` : gt`Auto-listen paused`}
        </Button>

        {/* Voice & Speed Settings Popover */}
        <Popover>
          <PopoverTrigger
            render={
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={gt`Voice and speed settings`}
              />
            }
          >
            <SlidersHorizontalIcon />
            {gt`Voice`}
          </PopoverTrigger>
          <PopoverPopup side="top" align="center" width="sm">
            <div className="space-y-4">
              <PopoverTitle>{gt`Voice & speed`}</PopoverTitle>

              {tts.supported ? (
                <>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="localchat-tts-voice-select"
                      className="block text-xs font-medium text-muted-foreground"
                    >
                      {gt`Spoken voice`}
                    </label>
                    <select
                      id="localchat-tts-voice-select"
                      value={tts.voiceUri ?? ""}
                      onChange={(event) => tts.setVoiceUri(event.target.value || null)}
                      className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
                    >
                      <option value="">{gt`System default`}</option>
                      {tts.voices.map((voice) => (
                        <option key={voice.voiceURI} value={voice.voiceURI}>
                          {`${voice.name} (${voice.lang})`}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <label
                        htmlFor="localchat-tts-rate-slider"
                        className="font-medium text-muted-foreground"
                      >
                        {gt`Speaking speed`}
                      </label>
                      <span className="font-mono text-foreground">{`${tts.rate.toFixed(2).replace(/\.00$/, ".0")}x`}</span>
                    </div>
                    <input
                      id="localchat-tts-rate-slider"
                      type="range"
                      min={MIN_TTS_RATE}
                      max={MAX_TTS_RATE}
                      step={0.05}
                      value={tts.rate}
                      onChange={(event) => tts.setRate(Number.parseFloat(event.target.value))}
                      className="w-full accent-primary"
                    />
                    <div className="flex flex-wrap gap-1">
                      {SPEED_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => tts.setRate(preset)}
                          className={cn(
                            "rounded px-1.5 py-0.5 font-mono text-2xs transition-colors",
                            Math.abs(tts.rate - preset) < 0.01
                              ? "bg-primary text-primary-foreground"
                              : "bg-muted text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {`${preset}x`}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {gt`Text-to-speech playback is not supported in this browser.`}
                </p>
              )}

              <div className="border-t border-border/60 pt-2.5">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={handleOpenVoiceSettings}
                  className="w-full justify-between"
                >
                  <span>{gt`Voice input settings`}</span>
                  <ExternalLinkIcon className="size-3.5" />
                </Button>
              </div>
            </div>
          </PopoverPopup>
        </Popover>

        {/* End Conversation */}
        <Button type="button" size="sm" variant="destructive" onClick={handleClose}>
          <PhoneOffIcon />
          {gt`End conversation`}
        </Button>
      </footer>
    </div>
  );
}
