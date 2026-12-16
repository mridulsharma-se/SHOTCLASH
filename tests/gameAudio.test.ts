import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GameAudio } from "../client/src/game/GameAudio.js";

class FakeAudioParam {
  value = 0;

  setValueAtTime(value: number, _time: number): void {
    this.value = value;
  }

  setTargetAtTime(value: number, _time: number, _constant: number): void {
    this.value = value;
  }

  exponentialRampToValueAtTime(value: number, _time: number): void {
    this.value = value;
  }
}

class FakeAudioNode extends EventTarget {
  readonly connections: FakeAudioNode[] = [];
  disconnectCount = 0;

  connect(destination: FakeAudioNode): FakeAudioNode {
    this.connections.push(destination);
    return destination;
  }

  disconnect(): void {
    this.disconnectCount += 1;
    this.connections.length = 0;
  }
}

class FakeScheduledSource extends FakeAudioNode {
  startCount = 0;
  stopCount = 0;

  constructor(private readonly autoEndOnStop: boolean) {
    super();
  }

  start(_when?: number): void {
    this.startCount += 1;
  }

  stop(_when?: number): void {
    this.stopCount += 1;
    if (this.autoEndOnStop) this.dispatchEvent(new Event("ended"));
  }
}

class FakeGainNode extends FakeAudioNode {
  readonly gain = new FakeAudioParam();
}

class FakeOscillatorNode extends FakeScheduledSource {
  readonly frequency = new FakeAudioParam();
  type: OscillatorType = "sawtooth";
}

class FakeBufferSourceNode extends FakeScheduledSource {
  buffer: AudioBuffer | null = null;
}

class FakeBiquadFilterNode extends FakeAudioNode {
  frequency = new FakeAudioParam();
  type: BiquadFilterType = "lowpass";
}

class FakePannerNode extends FakeAudioNode {
  panningModel: PanningModelType = "equalpower";
  distanceModel: DistanceModelType = "inverse";
  refDistance = 1;
  maxDistance = 10_000;
  rolloffFactor = 1;
  positionX = new FakeAudioParam();
  positionY = new FakeAudioParam();
  positionZ = new FakeAudioParam();
}

class FakeAudioBuffer {
  constructor(private readonly length: number) {}

  getChannelData(_channel: number): Float32Array {
    return new Float32Array(this.length);
  }
}

class FakeAudioListener {
  positionX = new FakeAudioParam();
  positionY = new FakeAudioParam();
  positionZ = new FakeAudioParam();
}

let autoEndOnStopForNewContexts = true;

class FakeAudioContext {
  readonly destination = new FakeAudioNode();
  readonly listener = new FakeAudioListener();
  readonly nodes: FakeAudioNode[] = [];
  readonly sampleRate = 8_000;
  readonly currentTime = 4;
  state: AudioContextState = "suspended";
  resumeCount = 0;
  suspendCount = 0;
  closeCount = 0;
  autoEndOnStop = autoEndOnStopForNewContexts;

  private track<T extends FakeAudioNode>(node: T): T {
    this.nodes.push(node);
    return node;
  }

  createGain(): GainNode {
    return this.track(new FakeGainNode()) as unknown as GainNode;
  }

  createOscillator(): OscillatorNode {
    return this.track(new FakeOscillatorNode(this.autoEndOnStop)) as unknown as OscillatorNode;
  }

  createPanner(): PannerNode {
    return this.track(new FakePannerNode()) as unknown as PannerNode;
  }

  createBuffer(_channels: number, length: number, _sampleRate: number): AudioBuffer {
    return new FakeAudioBuffer(length) as unknown as AudioBuffer;
  }

  createBufferSource(): AudioBufferSourceNode {
    return this.track(new FakeBufferSourceNode(this.autoEndOnStop)) as unknown as AudioBufferSourceNode;
  }

  createBiquadFilter(): BiquadFilterNode {
    return this.track(new FakeBiquadFilterNode()) as unknown as BiquadFilterNode;
  }

  resume(): Promise<void> {
    this.resumeCount += 1;
    this.state = "running";
    return Promise.resolve();
  }

  suspend(): Promise<void> {
    this.suspendCount += 1;
    this.state = "suspended";
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closeCount += 1;
    this.state = "closed";
    return Promise.resolve();
  }
}

describe("GameAudio", () => {
  let context: FakeAudioContext | null = null;

  beforeEach(() => {
    autoEndOnStopForNewContexts = true;
    class TestAudioContext extends FakeAudioContext {
      constructor() {
        super();
        context = this;
      }
    }

    vi.stubGlobal("window", { AudioContext: TestAudioContext });
    vi.stubGlobal("AudioContext", TestAudioContext);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    context = null;
    autoEndOnStopForNewContexts = true;
  });

  it("preserves HRTF positioning, attenuation and master volume while releasing shot nodes", () => {
    const audio = new GameAudio();
    audio.setVolume(0.64);
    audio.playSpatialShot("sniper", { x: 12, y: 3, z: -4 }, { x: 1, y: 2, z: 3 });

    const createdContext = context;
    expect(createdContext).not.toBeNull();
    if (!createdContext) throw new Error("AudioContext was not created.");

    const master = createdContext.nodes.find((node): node is FakeGainNode => node instanceof FakeGainNode);
    const panner = createdContext.nodes.find((node): node is FakePannerNode => node instanceof FakePannerNode);
    expect(master).toBeDefined();
    expect(panner).toBeDefined();
    if (!master || !panner) throw new Error("Expected master gain and spatial panner nodes.");

    expect(createdContext.resumeCount).toBe(1);
    expect(master.gain.value).toBeCloseTo(0.64);
    expect(panner.panningModel).toBe("HRTF");
    expect(panner.distanceModel).toBe("inverse");
    expect(panner.refDistance).toBe(4);
    expect(panner.maxDistance).toBe(48);
    expect(panner.rolloffFactor).toBe(1.15);
    expect(panner.positionX.value).toBe(12);
    expect(panner.positionY.value).toBe(3);
    expect(panner.positionZ.value).toBe(-4);
    expect(createdContext.listener.positionX.value).toBe(1);
    expect(createdContext.listener.positionY.value).toBe(2);
    expect(createdContext.listener.positionZ.value).toBe(3);
    expect(createdContext.nodes.some((node) => node instanceof FakeOscillatorNode)).toBe(true);
    expect(createdContext.nodes.some((node) => node instanceof FakeBufferSourceNode)).toBe(true);
    expect(createdContext.nodes.filter((node) => node !== master).every((node) => node.disconnectCount === 1)).toBe(true);

    audio.setVolume(0.42);
    expect(master.gain.value).toBeCloseTo(0.42);
    audio.dispose();
    expect(createdContext.nodes.every((node) => node.disconnectCount === 1)).toBe(true);
    expect(createdContext.closeCount).toBe(1);
  });

  it("keeps audio suspended after focus loss until a fresh user gesture", () => {
    const audio = new GameAudio();
    audio.playShot("assaultRifle");
    const createdContext = context;
    expect(createdContext).not.toBeNull();
    if (!createdContext) throw new Error("AudioContext was not created.");
    expect(createdContext.resumeCount).toBe(1);

    audio.suspendForFocusLoss();
    expect(createdContext.suspendCount).toBe(1);
    expect(createdContext.state).toBe("suspended");
    audio.playFootstep(false);
    expect(createdContext.resumeCount).toBe(1);
    expect(createdContext.state).toBe("suspended");

    audio.resumeFromUserGesture();
    expect(createdContext.resumeCount).toBe(2);
    expect(createdContext.state).toBe("running");
    audio.dispose();
  });

  it("disconnects in-flight nodes and closes the context during disposal", () => {
    autoEndOnStopForNewContexts = false;
    const audio = new GameAudio();
    audio.playSpatialShot("assaultRifle", { x: -5, y: 2, z: 9 }, { x: 0, y: 1, z: 0 });

    const createdContext = context;
    expect(createdContext).not.toBeNull();
    if (!createdContext) throw new Error("AudioContext was not created.");
    audio.dispose();

    expect(createdContext.nodes.every((node) => node.disconnectCount === 1)).toBe(true);
    expect(createdContext.closeCount).toBe(1);
    expect(createdContext.state).toBe("closed");
  });
});
