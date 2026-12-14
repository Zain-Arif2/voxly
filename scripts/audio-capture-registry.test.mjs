import assert from "node:assert/strict";
import test from "node:test";
import { AudioCaptureRegistry } from "../src/main/audioCaptureRegistry.ts";
import { getAudioCaptureErrorMessage, getFriendlyAudioError } from "../src/shared/audioCapture.ts";

function owner(id) {
  return { id, destroyed: false, isDestroyed() { return this.destroyed; } };
}

test("begin is idempotent for the same owner and capture identifier", () => {
  const registry = new AudioCaptureRegistry();
  const captureOwner = owner(1);
  let begins = 0;
  const begin = () => { begins += 1; };
  const cancel = () => undefined;

  assert.deepEqual(registry.begin("meeting-1", captureOwner, begin, cancel), { ok: true, reused: false });
  assert.deepEqual(registry.begin("meeting-1", captureOwner, begin, cancel), { ok: true, reused: true });
  assert.equal(begins, 1);
});

test("a destroyed owner's stale session is released before another capture starts", () => {
  const registry = new AudioCaptureRegistry();
  const staleOwner = owner(1);
  const activeOwner = owner(2);
  const cancelled = [];
  registry.begin("stale", staleOwner, () => undefined, (id) => cancelled.push(id));
  staleOwner.destroyed = true;

  const result = registry.begin("fresh", activeOwner, () => undefined, (id) => cancelled.push(id));
  assert.deepEqual(result, { ok: true, reused: false });
  assert.deepEqual(cancelled, ["stale"]);
  assert.equal(registry.size, 1);
});

test("a different live owner receives capture_busy without being displaced", () => {
  const registry = new AudioCaptureRegistry();
  const firstOwner = owner(1);
  const secondOwner = owner(2);
  registry.begin("dictation", firstOwner, () => undefined, () => undefined);

  assert.deepEqual(
    registry.begin("meeting", secondOwner, () => assert.fail("busy capture must not start"), () => undefined),
    { ok: false, code: "capture_busy" },
  );
  assert.equal(registry.size, 1);
});

test("a cue-blocking reservation is adopted by begin for the same owner", () => {
  const registry = new AudioCaptureRegistry();
  const captureOwner = owner(1);
  let begins = 0;

  assert.deepEqual(registry.reserve("meeting", captureOwner, () => undefined), { ok: true, reused: false });
  assert.deepEqual(
    registry.begin("meeting", captureOwner, () => { begins += 1; }, () => undefined),
    { ok: true, reused: true },
  );
  assert.equal(begins, 1);
  assert.equal(registry.size, 1);
});

test("capture resources are released on startup error, stop, owner close, and app quit", () => {
  const registry = new AudioCaptureRegistry();
  const firstOwner = owner(1);
  const secondOwner = owner(2);
  const cancelled = [];

  assert.deepEqual(
    registry.begin("error", firstOwner, () => { throw new Error("private detail"); }, (id) => cancelled.push(id)),
    { ok: false, code: "capture_start_failed" },
  );
  registry.begin("stop", firstOwner, () => undefined, (id) => cancelled.push(id));
  registry.release("stop", firstOwner.id, (id) => cancelled.push(id));
  registry.begin("closed", firstOwner, () => undefined, (id) => cancelled.push(id));
  registry.releaseOwner(firstOwner.id, (id) => cancelled.push(id));
  registry.begin("quit", secondOwner, () => undefined, (id) => cancelled.push(id));
  registry.releaseAll((id) => cancelled.push(id));

  assert.deepEqual(cancelled, ["error", "stop", "closed", "quit"]);
  assert.equal(registry.size, 0);
});

test("capture error codes map to friendly copy and hide Electron IPC wording", () => {
  assert.equal(getAudioCaptureErrorMessage("capture_busy"), "Recording is already in use. Try again in a moment.");
  assert.equal(
    getFriendlyAudioError(new Error("Error invoking remote method 'audio:begin-session'")),
    "Could not start or finish the recording. Please try again.",
  );
});
