export interface MobileInputActions {
  onMove: (forward: number, strafe: number) => void;
  onLook: (deltaX: number, deltaY: number) => void;
  onFire: (pressed: boolean) => void;
  onAim: (pressed: boolean) => void;
  onJump: (pressed: boolean) => void;
  onSprint: (pressed: boolean) => void;
  onReload: () => void;
  onWeaponCycle: (direction: -1 | 1) => void;
}

export interface JoystickVector {
  x: number;
  y: number;
}

type MobileButtonAction =
  | "fire"
  | "ads"
  | "reload"
  | "jump"
  | "sprint"
  | "weapon-prev"
  | "weapon-next";

export function normalizeJoystickVector(
  deltaX: number,
  deltaY: number,
  radius: number,
  deadZone = 0.14
): JoystickVector {
  if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY) || !Number.isFinite(radius) || radius <= 0) {
    return { x: 0, y: 0 };
  }

  const rawX = deltaX / radius;
  const rawY = deltaY / radius;
  const magnitude = Math.hypot(rawX, rawY);
  const threshold = Math.min(0.95, Math.max(0, deadZone));
  if (magnitude <= threshold || magnitude === 0) return { x: 0, y: 0 };

  const strength = (Math.min(1, magnitude) - threshold) / (1 - threshold);
  const scale = strength / magnitude;
  return { x: rawX * scale, y: rawY * scale };
}

export function clampTouchLookDelta(delta: number, limit = 120): number {
  if (!Number.isFinite(delta)) return 0;
  const safeLimit = Math.max(1, Math.abs(limit));
  return Math.max(-safeLimit, Math.min(safeLimit, delta));
}

export function supportsTouchInput(): boolean {
  if (typeof window === "undefined") return false;
  const coarsePointer = typeof window.matchMedia === "function"
    && window.matchMedia("(pointer: coarse)").matches;
  const touchPoints = typeof navigator !== "undefined" && navigator.maxTouchPoints > 0;
  return coarsePointer || touchPoints;
}

/**
 * Owns the touch-only control surface. Pointer IDs are tracked independently so
 * movement, camera look, and action buttons can be used simultaneously.
 */
export class MobileInputController {
  readonly enabled: boolean;

  private readonly actions: MobileInputActions;
  private root: HTMLDivElement | null = null;
  private joystickBase: HTMLDivElement | null = null;
  private joystickKnob: HTMLDivElement | null = null;
  private lookZone: HTMLDivElement | null = null;
  private readonly buttonElements = new Map<MobileButtonAction, HTMLButtonElement>();
  private joystickPointerId: number | null = null;
  private lookPointerId: number | null = null;
  private lookLastX = 0;
  private lookLastY = 0;
  private readonly buttonPointers = new Map<number, MobileButtonAction>();
  private readonly activeButtons = new Set<MobileButtonAction>();

  private readonly onWindowBlur = (): void => this.releaseAll();
  private readonly onVisibilityChange = (): void => {
    if (document.visibilityState !== "visible") this.releaseAll();
  };

  constructor(
    host: HTMLElement,
    actions: MobileInputActions,
    options: { enabled?: boolean } = {}
  ) {
    this.actions = actions;
    this.enabled = options.enabled ?? supportsTouchInput();
    if (!this.enabled) return;

    const root = document.createElement("div");
    root.className = "mobile-controls is-active";
    root.setAttribute("role", "group");
    root.setAttribute("aria-label", "SHOTCLASH touch controls");

    const lookZone = document.createElement("div");
    lookZone.className = "mobile-look-zone";
    lookZone.setAttribute("aria-label", "Drag to look around");
    lookZone.addEventListener("pointerdown", this.onLookPointerDown);
    lookZone.addEventListener("pointermove", this.onLookPointerMove);
    lookZone.addEventListener("pointerup", this.onLookPointerEnd);
    lookZone.addEventListener("pointercancel", this.onLookPointerEnd);
    lookZone.addEventListener("lostpointercapture", this.onLookPointerEnd);
    this.lookZone = lookZone;

    const lookHint = document.createElement("span");
    lookHint.className = "mobile-look-hint";
    lookHint.textContent = "DRAG TO LOOK";
    lookZone.append(lookHint);

    const joystick = document.createElement("div");
    joystick.className = "mobile-joystick";
    joystick.setAttribute("role", "group");
    joystick.setAttribute("aria-label", "Movement joystick");

    const joystickBase = document.createElement("div");
    joystickBase.className = "mobile-joystick-base";
    joystickBase.addEventListener("pointerdown", this.onJoystickPointerDown);
    joystickBase.addEventListener("pointermove", this.onJoystickPointerMove);
    joystickBase.addEventListener("pointerup", this.onJoystickPointerEnd);
    joystickBase.addEventListener("pointercancel", this.onJoystickPointerEnd);
    joystickBase.addEventListener("lostpointercapture", this.onJoystickPointerEnd);

    const joystickKnob = document.createElement("div");
    joystickKnob.className = "mobile-joystick-knob";
    joystickBase.append(joystickKnob);
    this.joystickBase = joystickBase;
    this.joystickKnob = joystickKnob;

    const joystickLabel = document.createElement("span");
    joystickLabel.className = "mobile-joystick-label";
    joystickLabel.textContent = "MOVE";
    joystick.append(joystickBase, joystickLabel);

    const actionCluster = document.createElement("div");
    actionCluster.className = "mobile-action-cluster";
    actionCluster.setAttribute("role", "group");
    actionCluster.setAttribute("aria-label", "Combat actions");

    const definitions: Array<{
      action: MobileButtonAction;
      label: string;
      accessibleName: string;
      className: string;
    }> = [
      { action: "weapon-prev", label: "−", accessibleName: "Previous weapon", className: "mobile-weapon-prev" },
      { action: "weapon-next", label: "+", accessibleName: "Next weapon", className: "mobile-weapon-next" },
      { action: "sprint", label: "SPRINT", accessibleName: "Hold to sprint", className: "mobile-sprint" },
      { action: "reload", label: "RELOAD", accessibleName: "Reload weapon", className: "mobile-reload" },
      { action: "jump", label: "JUMP", accessibleName: "Hold to jump", className: "mobile-jump" },
      { action: "ads", label: "ADS", accessibleName: "Hold to aim down sights", className: "mobile-ads" },
      { action: "fire", label: "FIRE", accessibleName: "Hold to fire", className: "mobile-fire" }
    ];

    for (const definition of definitions) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mobile-control-button " + definition.className;
      button.textContent = definition.label;
      button.setAttribute("aria-label", definition.accessibleName);
      button.addEventListener("pointerdown", (event) => this.onButtonPointerDown(event, definition.action, button));
      button.addEventListener("pointerup", (event) => this.onButtonPointerEnd(event));
      button.addEventListener("pointercancel", (event) => this.onButtonPointerEnd(event));
      button.addEventListener("lostpointercapture", (event) => this.onButtonPointerEnd(event));
      actionCluster.append(button);
      this.buttonElements.set(definition.action, button);
    }

    root.append(lookZone, joystick, actionCluster);
    host.append(root);
    this.root = root;

    window.addEventListener("blur", this.onWindowBlur);
    window.addEventListener("pagehide", this.onWindowBlur);
    document.addEventListener("visibilitychange", this.onVisibilityChange);
  }

  private onJoystickPointerDown = (event: PointerEvent): void => {
    if (this.joystickPointerId !== null) return;
    event.preventDefault();
    this.joystickPointerId = event.pointerId;
    try { this.joystickBase?.setPointerCapture(event.pointerId); } catch { /* Pointer capture can be unavailable in embedded browsers. */ }
    this.updateJoystick(event);
  };

  private onJoystickPointerMove = (event: PointerEvent): void => {
    if (event.pointerId !== this.joystickPointerId) return;
    event.preventDefault();
    this.updateJoystick(event);
  };

  private onJoystickPointerEnd = (event: PointerEvent): void => {
    if (event.pointerId !== this.joystickPointerId) return;
    this.joystickPointerId = null;
    this.resetJoystick();
  };

  private updateJoystick(event: PointerEvent): void {
    const base = this.joystickBase;
    if (!base) return;
    const rect = base.getBoundingClientRect();
    const radius = Math.max(1, Math.min(rect.width, rect.height) * 0.36);
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const vector = normalizeJoystickVector(event.clientX - centerX, event.clientY - centerY, radius);
    if (this.joystickKnob) {
      this.joystickKnob.style.transform = "translate(" + (vector.x * radius) + "px, " + (vector.y * radius) + "px)";
    }
    this.actions.onMove(-vector.y, vector.x);
  }

  private resetJoystick(): void {
    if (this.joystickKnob) this.joystickKnob.style.transform = "translate(0px, 0px)";
    this.actions.onMove(0, 0);
  }

  private onLookPointerDown = (event: PointerEvent): void => {
    if (this.lookPointerId !== null) return;
    event.preventDefault();
    this.lookPointerId = event.pointerId;
    this.lookLastX = event.clientX;
    this.lookLastY = event.clientY;
    try { this.lookZone?.setPointerCapture(event.pointerId); } catch { /* Pointer capture can be unavailable in embedded browsers. */ }
  };

  private onLookPointerMove = (event: PointerEvent): void => {
    if (event.pointerId !== this.lookPointerId) return;
    event.preventDefault();
    const deltaX = clampTouchLookDelta(event.clientX - this.lookLastX);
    const deltaY = clampTouchLookDelta(event.clientY - this.lookLastY);
    this.lookLastX = event.clientX;
    this.lookLastY = event.clientY;
    if (deltaX !== 0 || deltaY !== 0) this.actions.onLook(deltaX, deltaY);
  };

  private onLookPointerEnd = (event: PointerEvent): void => {
    if (event.pointerId !== this.lookPointerId) return;
    this.lookPointerId = null;
  };

  private onButtonPointerDown(
    event: PointerEvent,
    action: MobileButtonAction,
    button: HTMLButtonElement
  ): void {
    if (this.buttonPointers.has(event.pointerId) || this.activeButtons.has(action)) return;
    event.preventDefault();
    event.stopPropagation();
    this.buttonPointers.set(event.pointerId, action);
    this.activeButtons.add(action);
    button.classList.add("is-pressed");
    try { button.setPointerCapture(event.pointerId); } catch { /* Pointer capture can be unavailable in embedded browsers. */ }

    switch (action) {
      case "fire": this.actions.onFire(true); break;
      case "ads": this.actions.onAim(true); break;
      case "jump": this.actions.onJump(true); break;
      case "sprint": this.actions.onSprint(true); break;
      case "reload": this.actions.onReload(); break;
      case "weapon-prev": this.actions.onWeaponCycle(-1); break;
      case "weapon-next": this.actions.onWeaponCycle(1); break;
    }
  }

  private onButtonPointerEnd(event: PointerEvent): void {
    const action = this.buttonPointers.get(event.pointerId);
    if (!action) return;
    this.buttonPointers.delete(event.pointerId);
    this.activeButtons.delete(action);
    this.buttonElements.get(action)?.classList.remove("is-pressed");
    this.releaseButtonAction(action);
  }

  private releaseButtonAction(action: MobileButtonAction): void {
    switch (action) {
      case "fire": this.actions.onFire(false); break;
      case "ads": this.actions.onAim(false); break;
      case "jump": this.actions.onJump(false); break;
      case "sprint": this.actions.onSprint(false); break;
      case "reload":
      case "weapon-prev":
      case "weapon-next":
        break;
    }
  }

  private releaseCapture(element: HTMLElement | null, pointerId: number): void {
    try {
      if (element?.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
    } catch { /* The browser may already have cancelled this pointer. */ }
  }

  /** Releases every held action after cancellation, focus loss, or pause. */
  releaseAll(): void {
    const joystickPointer = this.joystickPointerId;
    const lookPointer = this.lookPointerId;
    const activeActions = Array.from(this.activeButtons);
    const buttonPointers = Array.from(this.buttonPointers.entries());

    this.joystickPointerId = null;
    this.lookPointerId = null;
    this.buttonPointers.clear();
    this.activeButtons.clear();

    if (joystickPointer !== null) this.releaseCapture(this.joystickBase, joystickPointer);
    if (lookPointer !== null) this.releaseCapture(this.lookZone, lookPointer);
    for (const [pointerId, action] of buttonPointers) {
      this.releaseCapture(this.buttonElements.get(action) ?? null, pointerId);
    }

    this.resetJoystick();
    for (const action of activeActions) {
      this.buttonElements.get(action)?.classList.remove("is-pressed");
      this.releaseButtonAction(action);
    }
  }

  destroy(): void {
    this.releaseAll();
    window.removeEventListener("blur", this.onWindowBlur);
    window.removeEventListener("pagehide", this.onWindowBlur);
    document.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.root?.remove();
    this.root = null;
  }
}
