import assert from "node:assert/strict";
import test from "node:test";
import { friendlyAppName } from "../src/shared/appName.ts";

test("maps common process names to friendly application names", () => {
  assert.equal(friendlyAppName("notepad.exe"), "Notepad");
  assert.equal(friendlyAppName("chrome"), "Chrome");
  assert.equal(friendlyAppName("msedge.exe"), "Edge");
  assert.equal(friendlyAppName("Code.exe"), "VS Code");
  assert.equal(friendlyAppName("WINWORD.EXE"), "Word");
  assert.equal(friendlyAppName("slack.exe"), "Slack");
  assert.equal(friendlyAppName("Discord"), "Discord");
  assert.equal(friendlyAppName("C:\\Apps\\Voxly\\voxly.exe"), "Voxly");
});

test("capitalizes unknown executable names and handles missing targets", () => {
  assert.equal(friendlyAppName("voice_recorder.exe"), "Voice Recorder");
  assert.equal(friendlyAppName(null), null);
  assert.equal(friendlyAppName("  "), null);
});
