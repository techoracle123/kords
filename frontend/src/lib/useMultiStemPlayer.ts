"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { resolveBackendUrl } from "./apiBase";
import {
  AnalysisResult,
  MixableStemName,
  PracticeSettings,
  StemName,
} from "./types";
import { studioSynth } from "./synthPiano";

const ALL_TRACKS: StemName[] = ["original", "vocals", "drums", "bass", "other"];
const MIX_STEMS: MixableStemName[] = ["vocals", "drums", "bass", "other"];

interface AudioGraphEntry {
  el: HTMLAudioElement;
  gain: GainNode;
  panner: StereoPannerNode;
  analyser: AnalyserNode;
}

export interface MultiStemPlayerState {
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  audioReady: boolean;
  audioUnavailableReason: string | null;
  usingVirtualSynthFallback: boolean;
  stemLevels: Record<MixableStemName, number>;
  play: () => Promise<void>;
  pause: () => void;
  togglePlay: () => Promise<void>;
  seek: (seconds: number) => void;
  relinkLocalOriginalFile: (file: File) => void;
}

export function useMultiStemPlayer(
  analysis: AnalysisResult | null,
  practice: PracticeSettings,
  cachedBlobs: Partial<Record<StemName, Blob>> | null,
  activeTransposedChordsMidiMap?: { start: number; end: number; midis: number[] }[]
): MultiStemPlayerState {
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [audioReady, setAudioReady] = useState(false);
  const [audioUnavailableReason, setAudioUnavailableReason] = useState<string | null>(null);
  const [usingVirtualSynthFallback, setUsingVirtualSynthFallback] = useState(false);
  const [stemLevels, setStemLevels] = useState<Record<MixableStemName, number>>({
    vocals: 0,
    drums: 0,
    bass: 0,
    other: 0,
  });

  const audioCtxRef = useRef<AudioContext | null>(null);
  const graphRef = useRef<Partial<Record<StemName, AudioGraphEntry>>>({});
  const objectUrlsRef = useRef<string[]>([]);
  const rafRef = useRef<number | null>(null);
  const practiceRef = useRef(practice);
  practiceRef.current = practice;

  const lastBeatPlayedRef = useRef<number>(-1);
  const lastVirtualChordIdxRef = useRef<number>(-1);
  const virtualStartWallRef = useRef<number>(0);
  const virtualOffsetSecRef = useRef<number>(0);

  const duration = analysis?.duration_seconds ?? 0;

  const ensureAudioContext = useCallback(() => {
    if (typeof window === "undefined") return null;
    if (!audioCtxRef.current) {
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtxRef.current = new Ctx();
    }
    if (audioCtxRef.current.state === "suspended") {
      audioCtxRef.current.resume().catch(() => {});
    }
    return audioCtxRef.current;
  }, []);

  const applyGainsAndRates = useCallback((p: PracticeSettings) => {
    const entries = graphRef.current;
    const anySolo = MIX_STEMS.some((s) => p.stemMix[s].solo);

    for (const track of ALL_TRACKS) {
      const node = entries[track];
      if (!node) continue;

      node.el.playbackRate = p.playbackRate;
      if ("preservesPitch" in node.el) {
        node.el.preservesPitch = true;
      }

      if (track === "original") {
        const target = p.listenSource === "original" ? 1.0 : 0.0;
        node.gain.gain.value = target;
        node.panner.pan.value = 0;
      } else {
        const ch = p.stemMix[track];
        const audible =
          p.listenSource === "stems" && !ch.muted && (!anySolo || ch.solo);
        node.gain.gain.value = audible ? ch.volume : 0.0;
        node.panner.pan.value = ch.pan;
      }
    }
  }, []);

  // Build or rebuild HTMLAudioElements whenever track or cached blobs change
  useEffect(() => {
    setIsPlaying(false);
    setCurrentTime(0);
    setAudioReady(false);
    setAudioUnavailableReason(null);
    setUsingVirtualSynthFallback(false);
    lastBeatPlayedRef.current = -1;
    lastVirtualChordIdxRef.current = -1;
    virtualOffsetSecRef.current = 0;

    // Tear down prior elements and object URLs
    Object.values(graphRef.current).forEach((entry) => {
      if (entry) {
        entry.el.pause();
        entry.el.src = "";
      }
    });
    graphRef.current = {};
    objectUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
    objectUrlsRef.current = [];

    if (!analysis) return;

    let cancelled = false;

    const setupTracks = async () => {
      const urls: Partial<Record<StemName, string>> = {};

      if (cachedBlobs && Object.keys(cachedBlobs).length > 0) {
        for (const t of ALL_TRACKS) {
          const b = cachedBlobs[t];
          if (b) {
            const objUrl = URL.createObjectURL(b);
            objectUrlsRef.current.push(objUrl);
            urls[t] = objUrl;
          }
        }
      }

      // Probe server original URL if not all blobs cached
      if (!urls.original && analysis.stems?.original?.url) {
        try {
          const headRes = await fetch(resolveBackendUrl(analysis.stems.original.url), { method: "HEAD" });
          if (headRes.ok) {
            for (const t of ALL_TRACKS) {
              if (!urls[t] && analysis.stems[t]?.url) {
                urls[t] = resolveBackendUrl(analysis.stems[t].url);
              }
            }
          } else {
            if (!cancelled) {
              setUsingVirtualSynthFallback(true);
              setAudioReady(true);
              setAudioUnavailableReason(
                "Temporary server stems expired for this saved project. Virtual Chord-Synth playback is active — or relink your local audio file."
              );
            }
            return;
          }
        } catch {
          if (!cancelled) {
            setUsingVirtualSynthFallback(true);
            setAudioReady(true);
            setAudioUnavailableReason(
              "Offline project mode: playing chords via built-in synth. Relink audio file anytime."
            );
          }
          return;
        }
      }

      if (cancelled) return;
      const ctx = ensureAudioContext();
      if (!ctx) return;

      const built: Partial<Record<StemName, AudioGraphEntry>> = {};
      let loadedCount = 0;
      const expected = Object.keys(urls).length;

      for (const t of ALL_TRACKS) {
        const srcUrl = urls[t];
        if (!srcUrl) continue;
        const el = new Audio();
        el.crossOrigin = "anonymous";
        el.preload = "auto";
        el.src = srcUrl;
        if ("preservesPitch" in el) {
          el.preservesPitch = true;
        }

        const mediaSource = ctx.createMediaElementSource(el);
        const gain = ctx.createGain();
        const panner = ctx.createStereoPanner();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;

        mediaSource.connect(gain);
        gain.connect(panner);
        panner.connect(analyser);
        analyser.connect(ctx.destination);

        const markLoaded = () => {
          loadedCount += 1;
          if (!cancelled && loadedCount >= Math.min(expected, 1)) {
            setAudioReady(true);
          }
        };
        el.addEventListener("loadedmetadata", markLoaded, { once: true });
        el.addEventListener("canplay", markLoaded, { once: true });

        built[t] = { el, gain, panner, analyser };
      }

      graphRef.current = built;
      applyGainsAndRates(practiceRef.current);
    };

    setupTracks();

    return () => {
      cancelled = true;
      Object.values(graphRef.current).forEach((entry) => {
        if (entry) {
          entry.el.pause();
          entry.el.src = "";
        }
      });
      graphRef.current = {};
      objectUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
      objectUrlsRef.current = [];
    };
  }, [analysis?.job_id, cachedBlobs, ensureAudioContext, applyGainsAndRates]);

  // Apply mixer/speed updates immediately
  useEffect(() => {
    applyGainsAndRates(practice);
  }, [practice, applyGainsAndRates]);

  const seek = useCallback(
    (seconds: number) => {
      const clamped = Math.max(0, Math.min(duration, seconds));
      setCurrentTime(clamped);
      virtualOffsetSecRef.current = clamped;
      virtualStartWallRef.current = performance.now();
      lastBeatPlayedRef.current = -1;
      lastVirtualChordIdxRef.current = -1;

      Object.values(graphRef.current).forEach((entry) => {
        if (entry) {
          try {
            entry.el.currentTime = clamped;
          } catch {
            // ignore before metadata ready
          }
        }
      });
    },
    [duration]
  );

  const pause = useCallback(() => {
    setIsPlaying(false);
    if (usingVirtualSynthFallback) {
      virtualOffsetSecRef.current = currentTime;
    }
    Object.values(graphRef.current).forEach((entry) => {
      entry?.el.pause();
    });
  }, [usingVirtualSynthFallback, currentTime]);

  const play = useCallback(async () => {
    if (!analysis) return;
    ensureAudioContext();

    if (usingVirtualSynthFallback) {
      if (currentTime >= duration - 0.05) {
        virtualOffsetSecRef.current = 0;
        setCurrentTime(0);
      } else {
        virtualOffsetSecRef.current = currentTime;
      }
      virtualStartWallRef.current = performance.now();
      setIsPlaying(true);
      return;
    }

    const entries = Object.values(graphRef.current).filter(Boolean) as AudioGraphEntry[];
    if (entries.length === 0) return;

    const master = graphRef.current.original?.el || entries[0].el;
    let startAt = master.currentTime;
    if (startAt >= duration - 0.08) {
      startAt = 0;
    }
    if (
      practiceRef.current.loopEnabled &&
      (startAt < practiceRef.current.loopStart || startAt >= practiceRef.current.loopEnd)
    ) {
      startAt = practiceRef.current.loopStart;
    }

    entries.forEach((e) => {
      e.el.currentTime = startAt;
      e.el.playbackRate = practiceRef.current.playbackRate;
    });
    applyGainsAndRates(practiceRef.current);

    await Promise.allSettled(entries.map((e) => e.el.play()));
    setIsPlaying(true);
  }, [analysis, usingVirtualSynthFallback, currentTime, duration, ensureAudioContext, applyGainsAndRates]);

  const togglePlay = useCallback(async () => {
    if (isPlaying) {
      pause();
    } else {
      await play();
    }
  }, [isPlaying, pause, play]);

  const relinkLocalOriginalFile = useCallback(
    (file: File) => {
      const ctx = ensureAudioContext();
      if (!ctx) return;
      const objUrl = URL.createObjectURL(file);
      objectUrlsRef.current.push(objUrl);

      const el = new Audio(objUrl);
      if ("preservesPitch" in el) el.preservesPitch = true;
      const src = ctx.createMediaElementSource(el);
      const gain = ctx.createGain();
      const panner = ctx.createStereoPanner();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(gain);
      gain.connect(panner);
      panner.connect(analyser);
      analyser.connect(ctx.destination);

      graphRef.current = { original: { el, gain, panner, analyser } };
      setUsingVirtualSynthFallback(false);
      setAudioUnavailableReason(null);
      setAudioReady(true);
    },
    [ensureAudioContext]
  );

  // Tight RAF synchronization loop: playhead, A–B loop, drift lock, stem meters, and beat metronome
  useEffect(() => {
    if (!isPlaying || !analysis) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      setStemLevels({ vocals: 0, drums: 0, bass: 0, other: 0 });
      return;
    }

    const freqBuf = new Uint8Array(128);
    const beats = analysis.tempo.beats || [];
    const downbeatSet = new Set((analysis.tempo.downbeats || []).map((d) => d.toFixed(2)));

    const tick = () => {
      const p = practiceRef.current;
      let tNow = 0;

      if (usingVirtualSynthFallback) {
        const elapsedSec = ((performance.now() - virtualStartWallRef.current) / 1000) * p.playbackRate;
        tNow = virtualOffsetSecRef.current + elapsedSec;

        if (p.loopEnabled && p.loopEnd > p.loopStart + 0.25 && tNow >= p.loopEnd) {
          virtualOffsetSecRef.current = p.loopStart;
          virtualStartWallRef.current = performance.now();
          tNow = p.loopStart;
          lastVirtualChordIdxRef.current = -1;
        } else if (tNow >= duration) {
          setIsPlaying(false);
          setCurrentTime(duration);
          return;
        }

        // Trigger virtual chord preview on chord change
        if (activeTransposedChordsMidiMap) {
          const cIdx = activeTransposedChordsMidiMap.findIndex(
            (c) => tNow >= c.start && tNow < c.end
          );
          if (cIdx !== -1 && cIdx !== lastVirtualChordIdxRef.current) {
            lastVirtualChordIdxRef.current = cIdx;
            studioSynth.playChordPreview(activeTransposedChordsMidiMap[cIdx].midis, 800);
          }
        }
      } else {
        const entries = graphRef.current;
        const masterEl =
          entries.original?.el ||
          entries.vocals?.el ||
          entries.drums?.el ||
          entries.bass?.el ||
          entries.other?.el;

        if (!masterEl) {
          rafRef.current = requestAnimationFrame(tick);
          return;
        }

        tNow = masterEl.currentTime;

        // A–B practice loop check
        if (p.loopEnabled && p.loopEnd > p.loopStart + 0.2 && tNow >= p.loopEnd) {
          ALL_TRACKS.forEach((k) => {
            const node = entries[k];
            if (node) node.el.currentTime = p.loopStart;
          });
          tNow = p.loopStart;
          lastBeatPlayedRef.current = -1;
        } else if (masterEl.ended || tNow >= duration - 0.02) {
          ALL_TRACKS.forEach((k) => entries[k]?.el.pause());
          setIsPlaying(false);
          setCurrentTime(duration);
          return;
        } else {
          // Drift-lock slave stems within 28ms of master
          for (const k of ALL_TRACKS) {
            const node = entries[k];
            if (!node || node.el === masterEl) continue;
            if (Math.abs(node.el.currentTime - tNow) > 0.032) {
              node.el.currentTime = tNow;
            }
          }
        }

        // Live stem level meters
        const nextLevels: Record<MixableStemName, number> = {
          vocals: 0,
          drums: 0,
          bass: 0,
          other: 0,
        };
        for (const s of MIX_STEMS) {
          const node = entries[s];
          if (node && node.gain.gain.value > 0.001) {
            node.analyser.getByteTimeDomainData(freqBuf);
            let sumSq = 0;
            for (let i = 0; i < freqBuf.length; i++) {
              const v = (freqBuf[i] - 128) / 128;
              sumSq += v * v;
            }
            const rms = Math.sqrt(sumSq / freqBuf.length);
            nextLevels[s] = Math.min(1, rms * 3.8);
          }
        }
        setStemLevels(nextLevels);
      }

      // Metronome click on beat crossings
      if (p.metronomeEnabled && beats.length > 0) {
        for (let i = 0; i < beats.length; i++) {
          const bt = beats[i];
          if (tNow >= bt && tNow - bt < 0.055 && lastBeatPlayedRef.current !== i) {
            lastBeatPlayedRef.current = i;
            studioSynth.playMetronomeClick(downbeatSet.has(bt.toFixed(2)));
            break;
          }
        }
      }

      setCurrentTime(tNow);
      rafRef.current = requestAnimationFrame(tick);
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [isPlaying, analysis, duration, usingVirtualSynthFallback, activeTransposedChordsMidiMap]);

  return {
    isPlaying,
    currentTime,
    duration,
    audioReady,
    audioUnavailableReason,
    usingVirtualSynthFallback,
    stemLevels,
    play,
    pause,
    togglePlay,
    seek,
    relinkLocalOriginalFile,
  };
}
