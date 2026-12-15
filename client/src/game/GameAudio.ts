import type { WeaponId } from "../../../shared/gameConfig.js";

export class GameAudio {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private volume = 0.38;
  private disposed = false;

  private getContext(): AudioContext | null {
    if (this.disposed || typeof window === "undefined" || !("AudioContext" in window)) return null;
    if (!this.context) {
      this.context = new AudioContext();
      this.master = this.context.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(this.context.destination);
    }
    if (this.context.state === "suspended") void this.context.resume();
    return this.context;
  }

  setVolume(value: number): void {
    this.volume = Math.min(1, Math.max(0, value));
    if (this.context && this.master) this.master.gain.setTargetAtTime(this.volume, this.context.currentTime, 0.025);
  }

  private toneAt(context: AudioContext, start: number, frequency: number, endFrequency: number,
    duration: number, level: number, type: OscillatorType = "sawtooth", destination?: AudioNode): void {
    if (!this.master) return;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, start);
    oscillator.frequency.exponentialRampToValueAtTime(Math.max(24, endFrequency), start + duration);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(level, start + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    oscillator.connect(gain);
    gain.connect(destination ?? this.master);
    oscillator.start(start);
    oscillator.stop(start + duration + 0.01);
  }

  private noise(duration: number, level: number, cutoff: number, destination?: AudioNode): void {
    const context = this.getContext();
    if (!context || !this.master) return;
    const length = Math.max(1, Math.floor(context.sampleRate * duration));
    const buffer = context.createBuffer(1, length, context.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) samples[i] = (Math.random() * 2 - 1) * Math.exp(-5 * i / length);
    const source = context.createBufferSource();
    const filter = context.createBiquadFilter();
    const gain = context.createGain();
    source.buffer = buffer;
    filter.type = "lowpass";
    filter.frequency.value = cutoff;
    gain.gain.setValueAtTime(level, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + duration);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(destination ?? this.master);
    source.start();
    source.stop(context.currentTime + duration);
  }

  playShot(weaponId: WeaponId): void {
    const context = this.getContext();
    if (!context) return;
    const frequencies: Record<WeaponId, number> = { assaultRifle: 145, sniper: 88, shotgun: 72, smg: 225, pistol: 185 };
    const durations: Record<WeaponId, number> = { assaultRifle: 0.105, sniper: 0.22, shotgun: 0.17, smg: 0.075, pistol: 0.12 };
    const duration = durations[weaponId];
    this.toneAt(context, context.currentTime, frequencies[weaponId], frequencies[weaponId] * 0.48,
      duration, weaponId === "sniper" ? 0.12 : 0.075, weaponId === "smg" ? "square" : "sawtooth");
    this.noise(weaponId === "sniper" ? 0.16 : 0.075, weaponId === "shotgun" ? 0.11 : 0.055,
      weaponId === "shotgun" ? 1150 : 2600);
  }

  playSpatialShot(weaponId: WeaponId, source: { x: number; y: number; z: number }, listener: { x: number; y: number; z: number }): void {
    const context = this.getContext();
    if (!context || !this.master) return;
    const panner = context.createPanner();
    panner.panningModel = "HRTF";
    panner.distanceModel = "inverse";
    panner.refDistance = 4;
    panner.maxDistance = 48;
    panner.rolloffFactor = 1.15;
    if ("positionX" in panner) {
      panner.positionX.setValueAtTime(source.x, context.currentTime);
      panner.positionY.setValueAtTime(source.y, context.currentTime);
      panner.positionZ.setValueAtTime(source.z, context.currentTime);
    } else {
      panner.setPosition(source.x, source.y, source.z);
    }
    if (context.listener.positionX) {
      context.listener.positionX.setValueAtTime(listener.x, context.currentTime);
      context.listener.positionY.setValueAtTime(listener.y, context.currentTime);
      context.listener.positionZ.setValueAtTime(listener.z, context.currentTime);
    } else {
      context.listener.setPosition(listener.x, listener.y, listener.z);
    }
    panner.connect(this.master);
    const frequencies: Record<WeaponId, number> = { assaultRifle: 145, sniper: 88, shotgun: 72, smg: 225, pistol: 185 };
    const durations: Record<WeaponId, number> = { assaultRifle: 0.105, sniper: 0.22, shotgun: 0.17, smg: 0.075, pistol: 0.12 };
    const duration = durations[weaponId];
    this.toneAt(context, context.currentTime, frequencies[weaponId], frequencies[weaponId] * 0.48,
      duration, weaponId === "sniper" ? 0.1 : 0.06, weaponId === "smg" ? "square" : "sawtooth", panner);
    this.noise(weaponId === "sniper" ? 0.14 : 0.065, weaponId === "shotgun" ? 0.085 : 0.04,
      weaponId === "shotgun" ? 1000 : 2300, panner);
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
    this.noise(sprinting ? 0.095 : 0.075, sprinting ? 0.026 : 0.018, 420);
  }

  dispose(): void {
    this.disposed = true;
    if (this.context && this.context.state !== "closed") void this.context.close();
    this.context = null;
    this.master = null;
  }
}
