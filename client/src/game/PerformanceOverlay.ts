import type { WebGLRenderer } from "three";

type PerformanceMemory = Performance & {
  memory?: { usedJSHeapSize?: number };
};

export class PerformanceOverlay {
  private readonly root: HTMLPreElement;
  private readonly frameTimes: number[] = [];
  private readonly initialHeapBytes: number | null;
  private peakHeapBytes: number | null;
  private peakGeometries = 0;
  private peakTextures = 0;
  private lastFrameAt = performance.now();
  private lastPaintAt = 0;
  private visible = false;

  constructor() {
    this.root = document.createElement("pre");
    this.root.dataset.testid = "performance-overlay";
    this.root.setAttribute("aria-label", "Development performance statistics");
    Object.assign(this.root.style, {
      position: "fixed", top: "12px", left: "12px", zIndex: "99999",
      margin: "0", padding: "10px 12px", minWidth: "220px",
      color: "#d9f3ff", background: "rgba(5, 12, 18, 0.88)",
      border: "1px solid rgba(56, 189, 248, 0.42)", borderRadius: "6px",
      font: "11px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace",
      whiteSpace: "pre", pointerEvents: "none", display: "none"
    });
    document.body.appendChild(this.root);
    this.initialHeapBytes = this.readHeapBytes();
    this.peakHeapBytes = this.initialHeapBytes;
    window.addEventListener("keydown", this.handleKeyDown);
  }

  private readHeapBytes(): number | null {
    const heap = (performance as PerformanceMemory).memory?.usedJSHeapSize;
    return typeof heap === "number" && Number.isFinite(heap) ? heap : null;
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (event.code !== "F3" || event.repeat) return;
    event.preventDefault();
    this.visible = !this.visible;
    this.root.style.display = this.visible ? "block" : "none";
  };

  update(renderer: WebGLRenderer, now = performance.now()): void {
    const frameTime = Math.max(0.01, now - this.lastFrameAt);
    this.lastFrameAt = now;
    this.frameTimes.push(frameTime);
    if (this.frameTimes.length > 240) this.frameTimes.shift();

    const heap = this.readHeapBytes();
    if (heap !== null) this.peakHeapBytes = Math.max(this.peakHeapBytes ?? heap, heap);
    this.peakGeometries = Math.max(this.peakGeometries, renderer.info.memory.geometries);
    this.peakTextures = Math.max(this.peakTextures, renderer.info.memory.textures);
    if (!this.visible || now - this.lastPaintAt < 500) return;
    this.lastPaintAt = now;

    const averageFrameMs = this.frameTimes.reduce((sum, value) => sum + value, 0)
      / Math.max(1, this.frameTimes.length);
    const sorted = [...this.frameTimes].sort((a, b) => a - b);
    const p99FrameMs = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))] ?? 16.67;
    const info = renderer.info;
    const heapText = heap === null ? "n/a" : (heap / 1_048_576).toFixed(1) + " MB";
    this.root.textContent = [
      "SHOTCLASH PERF · F3 TO HIDE",
      "AVG FPS      " + (1000 / Math.max(0.01, averageFrameMs)).toFixed(1),
      "1% LOW FPS   " + (1000 / Math.max(0.01, p99FrameMs)).toFixed(1),
      "FRAME TIME   " + averageFrameMs.toFixed(2) + " ms",
      "DRAW CALLS   " + info.render.calls,
      "TRIANGLES    " + info.render.triangles.toLocaleString(),
      "POINTS       " + info.render.points.toLocaleString(),
      "LINES        " + info.render.lines.toLocaleString(),
      "GEOMETRIES   " + info.memory.geometries,
      "TEXTURES     " + info.memory.textures,
      "PROGRAMS     " + (info.programs?.length ?? 0),
      "JS HEAP      " + heapText,
      "GPU TIMER    unavailable in WebGLRenderer"
    ].join("\n");
  }

  dispose(renderer?: WebGLRenderer): void {
    window.removeEventListener("keydown", this.handleKeyDown);
    const finalHeapBytes = this.readHeapBytes();
    const rendererInfo = renderer?.info;
    console.info(JSON.stringify({
      event: "shotclash_client_performance_session",
      initialHeapBytes: this.initialHeapBytes,
      peakHeapBytes: this.peakHeapBytes,
      finalHeapBytes,
      heapDeltaBytes: this.initialHeapBytes !== null && finalHeapBytes !== null
        ? finalHeapBytes - this.initialHeapBytes
        : null,
      rendererMemory: rendererInfo ? {
        geometries: rendererInfo.memory.geometries,
        textures: rendererInfo.memory.textures,
        programs: rendererInfo.programs?.length ?? 0
      } : null,
      peakRendererMemory: {
        geometries: this.peakGeometries,
        textures: this.peakTextures
      },
      note: "Heap samples are observational; browser garbage collection is not forced. WebGLRenderer does not expose GPU memory bytes."
    }));
    this.root.remove();
    this.frameTimes.length = 0;
  }
}
