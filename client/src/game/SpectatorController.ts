import * as THREE from "three";
import type {
  KillcamPayload,
  SpectatorCameraMode,
  SpectatorControllerState,
  SpectatorMode,
  SpectatorSnapshot,
  SpectatorTarget
} from "../../../shared/spectator.js";

interface ReceivedFrame {
  snapshot: SpectatorSnapshot;
  receivedAt: number;
}

function angleLerp(from: number, to: number, alpha: number): number {
  const difference = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  return from + difference * alpha;
}

function interpolateSnapshots(
  first: SpectatorSnapshot,
  second: SpectatorSnapshot,
  alpha: number
): SpectatorSnapshot {
  return {
    ...first,
    timestamp: THREE.MathUtils.lerp(first.timestamp, second.timestamp, alpha),
    x: THREE.MathUtils.lerp(first.x, second.x, alpha),
    y: THREE.MathUtils.lerp(first.y, second.y, alpha),
    z: THREE.MathUtils.lerp(first.z, second.z, alpha),
    yaw: angleLerp(first.yaw, second.yaw, alpha),
    pitch: THREE.MathUtils.lerp(first.pitch, second.pitch, alpha),
    serverTick: Math.round(THREE.MathUtils.lerp(first.serverTick, second.serverTick, alpha))
  };
}

export class SpectatorController {
  private mode: SpectatorMode = "inactive";
  private cameraMode: SpectatorCameraMode = "first-person";
  private targets: SpectatorTarget[] = [];
  private targetSessionId: string | null = null;
  private targetName: string | null = null;
  private liveFrames: ReceivedFrame[] = [];
  private killcamFrames: SpectatorSnapshot[] = [];
  private killcamElapsedMs = 0;
  private killcamDurationMs = 0;
  private killcamMetadata: { attackerName: string; weaponLabel: string; damage: number } | null = null;
  private freeYaw = 0;
  private freePitch = 0;
  private readonly freeKeys = new Set<string>();
  private cameraInitialized = false;
  private onStateChange?: (state: SpectatorControllerState) => void;
  private onKillcamComplete?: () => void;

  constructor(private readonly camera: THREE.PerspectiveCamera) {}

  setStateChangeHandler(handler?: (state: SpectatorControllerState) => void): void {
    this.onStateChange = handler;
    this.notify();
  }

  setKillcamCompleteHandler(handler?: () => void): void {
    this.onKillcamComplete = handler;
  }

  getState(): SpectatorControllerState {
    return {
      mode: this.mode,
      cameraMode: this.cameraMode,
      targetSessionId: this.targetSessionId,
      targetName: this.targetName,
      killcam: this.killcamMetadata ? {
        ...this.killcamMetadata,
        progress: this.killcamDurationMs > 0
          ? THREE.MathUtils.clamp(this.killcamElapsedMs / this.killcamDurationMs, 0, 1)
          : 1
      } : null
    };
  }

  setTargets(targets: SpectatorTarget[]): void {
    this.targets = targets.filter((target) => Boolean(target.sessionId && target.name));
    if (this.targetSessionId && !this.targets.some((target) => target.sessionId === this.targetSessionId)) {
      this.targetSessionId = null;
      this.targetName = null;
      this.liveFrames = [];
      if (this.mode === "live") this.mode = "waiting";
      this.notify();
    }
  }

  startWaiting(): void {
    if (this.mode === "killcam" || this.mode === "free") return;
    this.mode = "waiting";
    this.targetSessionId = null;
    this.targetName = null;
    this.targets = [];
    this.liveFrames = [];
    this.notify();
  }

  setSelectedTarget(target: SpectatorTarget | null): void {
    this.targetSessionId = target?.sessionId ?? null;
    this.targetName = target?.name ?? null;
    this.liveFrames = [];
    if (this.mode !== "killcam" && this.mode !== "free" && this.mode !== "inactive") {
      this.mode = target ? "live" : "waiting";
    }
    this.notify();
  }

  getNextTargetId(direction: -1 | 1): string | null {
    if (this.targets.length === 0) return null;
    const currentIndex = this.targets.findIndex((target) => target.sessionId === this.targetSessionId);
    const start = currentIndex < 0 ? (direction > 0 ? -1 : 0) : currentIndex;
    const nextIndex = (start + direction + this.targets.length) % this.targets.length;
    return this.targets[nextIndex]?.sessionId ?? null;
  }

  addLiveFrame(snapshot: SpectatorSnapshot): void {
    if (this.mode === "inactive" || this.mode === "free" || snapshot.sessionId !== this.targetSessionId || !snapshot.alive) return;
    const last = this.liveFrames[this.liveFrames.length - 1];
    if (last && snapshot.timestamp <= last.snapshot.timestamp) return;
    this.liveFrames.push({ snapshot: { ...snapshot }, receivedAt: performance.now() });
    while (this.liveFrames.length > 12) this.liveFrames.shift();
  }

  startKillcam(payload: KillcamPayload): void {
    this.killcamFrames = payload.frames
      .filter((frame) => Number.isFinite(frame.timestamp) && Number.isFinite(frame.x)
        && Number.isFinite(frame.y) && Number.isFinite(frame.z))
      .slice()
      .sort((a, b) => a.timestamp - b.timestamp);
    this.killcamElapsedMs = 0;
    this.killcamDurationMs = this.killcamFrames.length > 1
      ? Math.max(1, this.killcamFrames[this.killcamFrames.length - 1]!.timestamp - this.killcamFrames[0]!.timestamp)
      : 1;
    this.killcamMetadata = {
      attackerName: payload.attackerName,
      weaponLabel: payload.weaponLabel,
      damage: payload.damage
    };
    this.cameraMode = "first-person";
    this.mode = "killcam";
    this.liveFrames = [];
    this.cameraInitialized = true;
    this.notify();
  }

  skipKillcam(): void {
    if (this.mode !== "killcam") return;
    this.finishKillcam();
  }

  private finishKillcam(): void {
    this.killcamElapsedMs = this.killcamDurationMs;
    this.mode = this.targetSessionId ? "live" : "waiting";
    this.killcamMetadata = null;
    this.notify();
    this.onKillcamComplete?.();
  }

  startFreeCamera(): void {
    this.mode = "free";
    this.targetName = "FREE CAMERA";
    this.targetSessionId = null;
    this.cameraMode = "third-person";
    this.freeYaw = this.camera.rotation.y;
    this.freePitch = THREE.MathUtils.clamp(this.camera.rotation.x, -1.35, 1.35);
    this.freeKeys.clear();
    this.cameraInitialized = true;
    this.notify();
  }

  stop(): void {
    this.mode = "inactive";
    this.targetSessionId = null;
    this.targetName = null;
    this.killcamMetadata = null;
    this.killcamFrames = [];
    this.liveFrames = [];
    this.freeKeys.clear();
    this.targets = [];
    this.notify();
  }

  toggleCameraMode(): void {
    if (this.mode !== "live" && this.mode !== "waiting") return;
    this.cameraMode = this.cameraMode === "first-person" ? "third-person" : "first-person";
    this.notify();
  }

  setKey(code: string, down: boolean): void {
    if (this.mode !== "free") return;
    if (down) this.freeKeys.add(code);
    else this.freeKeys.delete(code);
  }

  handleMouseMove(movementX: number, movementY: number, sensitivity: number): void {
    if (this.mode !== "free") return;
    this.freeYaw -= movementX * sensitivity;
    this.freePitch = THREE.MathUtils.clamp(this.freePitch - movementY * sensitivity, -1.45, 1.45);
  }

  update(deltaSeconds: number): void {
    if (this.mode === "killcam") {
      this.updateKillcam(deltaSeconds);
      return;
    }
    if (this.mode === "live") {
      this.updateLiveCamera(deltaSeconds);
      return;
    }
    if (this.mode === "free") this.updateFreeCamera(deltaSeconds);
  }

  private updateKillcam(deltaSeconds: number): void {
    if (this.killcamFrames.length === 0) {
      this.finishKillcam();
      return;
    }
    this.killcamElapsedMs = Math.min(
      this.killcamDurationMs,
      this.killcamElapsedMs + Math.max(0, deltaSeconds) * 1000
    );
    const first = this.killcamFrames[0]!;
    const timestamp = first.timestamp + this.killcamElapsedMs;
    const pose = this.sampleTimeline(this.killcamFrames, timestamp);
    this.applyFirstPersonPose(pose, deltaSeconds);
    if (this.killcamElapsedMs >= this.killcamDurationMs) this.finishKillcam();
  }

  private sampleTimeline(frames: SpectatorSnapshot[], timestamp: number): SpectatorSnapshot {
    if (frames.length === 1 || timestamp <= frames[0]!.timestamp) return frames[0]!;
    const last = frames[frames.length - 1]!;
    if (timestamp >= last.timestamp) return last;
    for (let index = 0; index < frames.length - 1; index += 1) {
      const first = frames[index]!;
      const second = frames[index + 1]!;
      if (timestamp <= second.timestamp) {
        const alpha = (timestamp - first.timestamp) / Math.max(1, second.timestamp - first.timestamp);
        return interpolateSnapshots(first, second, THREE.MathUtils.clamp(alpha, 0, 1));
      }
    }
    return last;
  }

  private updateLiveCamera(deltaSeconds: number): void {
    if (!this.targetSessionId || this.liveFrames.length === 0) return;
    const renderAt = performance.now() - 120;
    const first = this.liveFrames[0]!;
    const last = this.liveFrames[this.liveFrames.length - 1]!;
    let pose = last.snapshot;
    if (this.liveFrames.length > 1 && renderAt <= last.receivedAt) {
      let pair = this.liveFrames;
      for (let index = 0; index < this.liveFrames.length - 1; index += 1) {
        if (renderAt <= this.liveFrames[index + 1]!.receivedAt) {
          pair = [this.liveFrames[index]!, this.liveFrames[index + 1]!];
          break;
        }
      }
      const left = pair[0]!;
      const right = pair[1]!;
      const alpha = THREE.MathUtils.clamp(
        (renderAt - left.receivedAt) / Math.max(1, right.receivedAt - left.receivedAt),
        0,
        1
      );
      pose = interpolateSnapshots(left.snapshot, right.snapshot, alpha);
    } else if (renderAt < first.receivedAt) {
      pose = first.snapshot;
    }
    if (this.cameraMode === "first-person") this.applyFirstPersonPose(pose, deltaSeconds);
    else this.applyThirdPersonPose(pose, deltaSeconds);
  }

  private applyFirstPersonPose(snapshot: SpectatorSnapshot, deltaSeconds: number): void {
    const targetPosition = new THREE.Vector3(snapshot.x, snapshot.y + 0.55, snapshot.z);
    const targetQuaternion = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(snapshot.pitch, snapshot.yaw, 0, "YXZ")
    );
    this.applyCameraTransform(targetPosition, targetQuaternion, deltaSeconds);
  }

  private applyThirdPersonPose(snapshot: SpectatorSnapshot, deltaSeconds: number): void {
    const forward = new THREE.Vector3(-Math.sin(snapshot.yaw), 0, -Math.cos(snapshot.yaw));
    const lookAt = new THREE.Vector3(snapshot.x, snapshot.y + 0.95, snapshot.z);
    const targetPosition = lookAt.clone()
      .addScaledVector(forward, -4.4)
      .add(new THREE.Vector3(0, 1.45, 0));
    const targetQuaternion = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().lookAt(targetPosition, lookAt, new THREE.Vector3(0, 1, 0))
    );
    this.applyCameraTransform(targetPosition, targetQuaternion, deltaSeconds);
  }

  private applyCameraTransform(
    position: THREE.Vector3,
    quaternion: THREE.Quaternion,
    deltaSeconds: number
  ): void {
    const alpha = this.cameraInitialized ? 1 - Math.exp(-14 * Math.max(0, deltaSeconds)) : 1;
    this.camera.position.lerp(position, alpha);
    this.camera.quaternion.slerp(quaternion, alpha);
    this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, 76, alpha);
    this.camera.updateProjectionMatrix();
    this.cameraInitialized = true;
  }

  private updateFreeCamera(deltaSeconds: number): void {
    const forward = new THREE.Vector3(-Math.sin(this.freeYaw), 0, -Math.cos(this.freeYaw));
    const right = new THREE.Vector3(Math.cos(this.freeYaw), 0, -Math.sin(this.freeYaw));
    const direction = new THREE.Vector3();
    if (this.freeKeys.has("KeyW") || this.freeKeys.has("ArrowUp")) direction.add(forward);
    if (this.freeKeys.has("KeyS") || this.freeKeys.has("ArrowDown")) direction.sub(forward);
    if (this.freeKeys.has("KeyD") || this.freeKeys.has("ArrowRight")) direction.add(right);
    if (this.freeKeys.has("KeyA") || this.freeKeys.has("ArrowLeft")) direction.sub(right);
    if (this.freeKeys.has("Space")) direction.y += 1;
    if (this.freeKeys.has("ControlLeft") || this.freeKeys.has("ControlRight")) direction.y -= 1;
    if (direction.lengthSq() > 0) {
      direction.normalize();
      const speed = this.freeKeys.has("ShiftLeft") || this.freeKeys.has("ShiftRight") ? 22 : 10;
      this.camera.position.addScaledVector(direction, speed * Math.max(0, deltaSeconds));
    }
    const targetQuaternion = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(this.freePitch, this.freeYaw, 0, "YXZ")
    );
    this.camera.quaternion.slerp(targetQuaternion, 1 - Math.exp(-18 * Math.max(0, deltaSeconds)));
    this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, 80, 1 - Math.exp(-8 * deltaSeconds));
    this.camera.updateProjectionMatrix();
  }

  private notify(): void {
    this.onStateChange?.(this.getState());
  }
}
