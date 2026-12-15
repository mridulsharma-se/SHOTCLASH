# Browser Runtime Validation

Run the checks on a current Chromium-based browser and Firefox. These checks are manual because focus, pointer lock, WebGL context loss, and physical controller behavior depend on the browser and hardware.

## Focus and input recovery

1. Start a local or hosted match and hold W, A, left mouse, and right mouse.
2. Switch to another tab, minimize the window, and switch to another application.
3. Confirm movement, firing, and aiming stop; pointer lock is released; the match shows a paused state.
4. Return to the game. Confirm no input resumes until Resume is clicked and pointer lock is granted.
5. Repeat while a gamepad stick and RT/LT are held. Confirm the controller must return to neutral before input is accepted.

## WebGL context recovery

With the game running, open DevTools Console and execute:

```js
const canvas = document.querySelector(".game-canvas");
const gl = canvas?.getContext("webgl2") ?? canvas?.getContext("webgl");
const loseContext = gl?.getExtension("WEBGL_lose_context");
if (!loseContext) {
  console.warn("WEBGL_lose_context is not supported in this browser.");
} else {
  loseContext.loseContext();
  setTimeout(() => loseContext.restoreContext(), 1500);
}
```

Expected behavior:
- The game displays a graphics recovery message and stops rendering while the context is lost.
- The same match scene and player state remain in memory.
- The renderer is recreated after restoration without starting a second animation loop.
- The match remains paused and can be resumed normally.

## Pointer lock, audio, and fullscreen

- Click Resume and verify pointer lock is acquired.
- Press Escape and verify the pause overlay appears.
- Deny pointer lock in browser permissions and verify a browser-specific recovery message appears.
- Switch tabs while sound is playing; verify audio suspends and resumes only after a user gesture.
- Toggle fullscreen from settings and verify the browser either enters fullscreen or displays a useful failure message.

## Gamepad

Use a standard-mapped controller:
- Left stick: move; right stick: look.
- RT: fire; LT: aim.
- A: jump; B: reload.
- Y / D-pad left or right: cycle weapons.
- Test dead-zone and look-sensitivity adjustments.
- Disconnect and reconnect the controller during a match; verify keyboard/mouse still work and no duplicate input processing occurs.

## Desktop layout

Inspect menu, pause/settings overlay, HUD, scoreboard, and game hints at:
- 1366 × 768
- 1440 × 900
- 1920 × 1080

Check that controls remain reachable without clipping or overlapping the game viewport. The game is desktop-first; no mobile touch gameplay is claimed.
