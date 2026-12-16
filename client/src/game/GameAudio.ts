import type { WeaponId } from "../../../shared/gameConfig.js";

type AudioPosition = { x: number; y: number; z: number };

export class GameAudio {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private volume = 0.38;
  private disposed = false;
  private focusSuspended = false;
  private readonly activeSources = new Set<AudioScheduledSourceNode>();
  private readonly activeNodes = new Set<AudioNode>();

  private getContext(): AudioContext | null {
    if (this.disposed || this.focusSuspended || typeof window === "undefined") return null;
    const AudioContextConstructor = window.AudioContext
      ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextConstructor) return null;
    if (this.context?.state === "closed") {
      this.context = null;
      this.master = null;
    }
    if (!this.context) {
      let context: AudioContext | null = null;
      let master: GainNode | null = null;
      try {
        context = new AudioContextConstructor();
        master = context.createGain();
        master.gain.value = this.volume;
        master.connect(context.destination);
        this.context = context;
        this.master = master;
      } catch {
        try { master?.disconnect(); } catch { /* The partially created graph may already be closed. */ }
        if (context && context.state !== "closed") void context.close().catch(() => undefined);
        return null;
      }
    }
    if (this.context.state === "suspended") void this.context.resume().catch(() => undefined);
    return this.context;
  }

  /** Prevent ambient sounds from unlocking audio after the page loses focus. */
  suspendForFocusLoss(): void {
    this.focusSuspended = true;
    const context = this.context;
    if (context && context.state !== "closed" && context.state !== "suspended") {
      void context.suspend().catch(() => undefined);
    }
  }

  /** Resume only from a fresh user gesture, as required by browser autoplay policies. */
  resumeFromUserGesture(): void {
    if (this.disposed) return;
    this.focusSuspended = false;
    this.getContext();
  }

  private disconnectNodes(nodes: readonly AudioNode[]): void {
    for (const node of nodes) {
      const wasTracked = this.activeNodes.delete(node);
      if (this.disposed && !wasTracked) continue;
      try {
        node.disconnect();
      } catch {
        // A node can already be disconnected when playback ends during disposal.
      }
    }
  }

  private trackSource(
    source: AudioScheduledSourceNode,
    nodes: readonly AudioNode[],
    onEnded?: () => void
  ): () => void {
    let cleaned = false;
    const cleanup = (): void => {
      if (cleaned) return;
      cleaned = true;
      source.removeEventListener("ended", cleanup);
      this.activeSources.delete(source);
      this.disconnectNodes(nodes);
      onEnded?.();
    };

    source.addEventListener("ended", cleanup, { once: true });
    this.activeSources.add(source);
    for (const node of nodes) this.activeNodes.add(node);
    return cleanup;
  }

  setVolume(value: number): void {
    this.volume = Math.min(1, Math.max(0, value));
    if (this.context && this.master) {
      this.master.gain.setTargetAtTime(this.volume, this.context.currentTime, 0.025);
    }
  }

  private toneAt(
    context: AudioContext,
    start: number,
    frequency: number,
    endFrequency: number,
    duration: number,
    level: number,
    type: OscillatorType = "sawtooth",
    destination?: AudioNode,
    onEnded?: () => void
  ): void {
    const master = this.master;
    if (!master || this.disposed) {
      onEnded?.();
      return;
    }

    let oscillator: OscillatorNode | null = null;
    let gain: GainNode | null = null;
    let cleanup: (() => void) | null = null;
    try {
      oscillator = context.createOscillator();
      gain = context.createGain();
      oscillator.type = type;
      oscillator.frequency.setValueAtTime(frequency, start);
      oscillator.frequency.exponentialRampToValueAtTime(Math.max(24, endFrequency), start + duration);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(level, start + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
      oscillator.connect(gain);
      gain.connect(destination ?? master);
      cleanup = this.trackSource(oscillator, [oscillator, gain], onEnded);
      oscillator.start(start);
      oscillator.stop(start + duration + 0.01);
    } catch {
      try { oscillator?.stop(); } catch { /* The source may not have started. */ }
      if (cleanup) {
        cleanup();
      } else {
        const nodes: AudioNode[] = [];
        if (oscillator) nodes.push(oscillator);
        if (gain) nodes.push(gain);
        this.disconnectNodes(nodes);
        onEnded?.();
      }
    }
  }

  private noise(
    context: AudioContext,
    duration: number,
    level: number,
    cutoff: number,
    destination?: AudioNode,
    onEnded?: () => void
  ): void {
    const master = this.master;
    if (!master || this.disposed) {
      onEnded?.();
      return;
    }

    let source: AudioBufferSourceNode | null = null;
    let filter: BiquadFilterNode | null = null;
    let gain: GainNode | null = null;
    let cleanup: (() => void) | null = null;
    try {
      const length = Math.max(1, Math.floor(context.sampleRate * duration));
      const buffer = context.createBuffer(1, length, context.sampleRate);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < length; i += 1) {
        samples[i] = (Math.random() * 2 - 1) * Math.exp(-5 * i / length);
      }

      source = context.createBufferSource();
      filter = context.createBiquadFilter();
      gain = context.createGain();
      source.buffer = buffer;
      filter.type = "lowpass";
      filter.frequency.value = cutoff;
      gain.gain.setValueAtTime(level, context.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + duration);
      source.connect(filter);
      filter.connect(gain);
      gain.connect(destination ?? master);
      cleanup = this.trackSource(source, [source, filter, gain], onEnded);
      source.start();
      source.stop(context.currentTime + duration);
    } catch {
      try { source?.stop(); } catch { /* The source may not have started. */ }
      if (cleanup) {
        cleanup();
      } else {
        const nodes: AudioNode[] = [];
        if (source) nodes.push(source);
        if (filter) nodes.push(filter);
        if (gain) nodes.push(gain);
        this.disconnectNodes(nodes);
        onEnded?.();
      }
    }
  }

  playShot(weaponId: WeaponId): void {
    const context = this.getContext();
    if (!context) return;
    const frequencies: Record<WeaponId, number> = { assaultRifle: 145, sniper: 88, shotgun: 72, smg: 225, pistol: 185 };
    const durations: Record<WeaponId, number> = { assaultRifle: 0.105, sniper: 0.22, shotgun: 0.17, smg: 0.075, pistol: 0.12 };
    const duration = durations[weaponId];
    this.toneAt(context, context.currentTime, frequencies[weaponId], frequencies[weaponId] * 0.48,
      duration, weaponId === "sniper" ? 0.12 : 0.075, weaponId === "smg" ? "square" : "sawtooth");
    this.noise(context, weaponId === "sniper" ? 0.16 : 0.075, weaponId === "shotgun" ? 0.11 : 0.055,
      weaponId === "shotgun" ? 1150 : 2600);
  }

  playSpatialShot(weaponId: WeaponId, source: AudioPosition, listener: AudioPosition): void {
    const context = this.getContext();
    const master = this.master;
    if (!context || !master) return;

    let panner: PannerNode | null = null;
    try {
      panner = context.createPanner();
      this.activeNodes.add(panner);
      panner.panningModel = "HRTF";
      panner.distanceModel = "inverse";
      panner.refDistance = 4;
      panner.maxDistance = 48;
      panner.rolloffFactor = 1.15;

      const positionTime = context.currentTime;
      panner.positionX.setValueAtTime(source.x, positionTime);
      panner.positionY.setValueAtTime(source.y, positionTime);
      panner.positionZ.setValueAtTime(source.z, positionTime);
      context.listener.positionX.setValueAtTime(listener.x, positionTime);
      context.listener.positionY.setValueAtTime(listener.y, positionTime);
      context.listener.positionZ.setValueAtTime(listener.z, positionTime);
      panner.connect(master);
    } catch {
      if (panner) this.disconnectNodes([panner]);
      return;
    }

    if (!panner) return;
    const spatialPanner = panner;
    let remainingSources = 2;
    const releasePanner = (): void => {
      remainingSources -= 1;
      if (remainingSources === 0) this.disconnectNodes([spatialPanner]);
    };

    const frequencies: Record<WeaponId, number> = { assaultRifle: 145, sniper: 88, shotgun: 72, smg: 225, pistol: 185 };
    const durations: Record<WeaponId, number> = { assaultRifle: 0.105, sniper: 0.22, shotgun: 0.17, smg: 0.075, pistol: 0.12 };
    const duration = durations[weaponId];
    this.toneAt(context, context.currentTime, frequencies[weaponId], frequencies[weaponId] * 0.48,
      duration, weaponId === "sniper" ? 0.1 : 0.06, weaponId === "smg" ? "square" : "sawtooth",
      spatialPanner, releasePanner);
    this.noise(context, weaponId === "sniper" ? 0.14 : 0.065, weaponId === "shotgun" ? 0.085 : 0.04,
      weaponId === "shotgun" ? 1000 : 2300, spatialPanner, releasePanner);
  }

  playHitConfirm(): void {
    const context = this.getContext();
    if (context) this.toneAt(context, context.currentTime, 920, 1380, 0.065, 0.055, "sine");
  }

  playReload(weaponId: WeaponId): void {
    const context = this.getContext();
    if (!context) return;
    const start = context.currentTime;
    const frequency = weaponId === "shotgun" ? 360 : 610;
    this.toneAt(context, start, frequency, frequency * 0.72, 0.045, 0.035, "triangle");
    this.toneAt(context, start + 0.19, frequency * 1.42, frequency * 0.9, 0.055, 0.028, "square");
  }

  playFootstep(sprinting: boolean): void {
    const context = this.getContext();
    if (context) this.noise(context, sprinting ? 0.095 : 0.075, sprinting ? 0.026 : 0.018, 420);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const source of this.activeSources) {
      try { source.stop(); } catch { /* A source may already have stopped. */ }
    }
    for (const node of this.activeNodes) {
      try { node.disconnect(); } catch { /* Context shutdown can race an ended event. */ }
    }
    this.activeSources.clear();
    this.activeNodes.clear();

    const context = this.context;
    try { this.master?.disconnect(); } catch { /* The context may already be closed. */ }
    this.context = null;
    this.master = null;
    if (context && context.state !== "closed") {
      void context.close().catch(() => undefined);
    }
  }
}
