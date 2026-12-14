import assert from "node:assert/strict";
import test from "node:test";
import { classifyShortcutIntent } from "../src/shared/voiceIntent.ts";
import { isEmailDraftRequest } from "../src/shared/emailDraft.ts";

test("keeps ordinary dictated text on the paste path", () => {
  assert.equal(classifyShortcutIntent("Good morning, the meeting starts at nine."), "dictation");
});

test("routes English questions and requests to the assistant", () => {
  assert.equal(classifyShortcutIntent("Can you explain this in simple words?"), "assistant");
  assert.equal(classifyShortcutIntent("Write an email with subject hello"), "assistant");
});

test("routes Roman Urdu questions and email requests to the assistant", () => {
  assert.equal(classifyShortcutIntent("Yar kya tum mere liye email likh sakte ho"), "assistant");
  assert.equal(classifyShortcutIntent("Email likho, subject hello"), "assistant");
});

test("routes Urdu-script questions and requests to the assistant", () => {
  assert.equal(classifyShortcutIntent("کیا آپ اس بات کی وضاحت کر سکتے ہیں؟"), "assistant");
  assert.equal(classifyShortcutIntent("میرے لیے ایک ای میل لکھو"), "assistant");
  assert.equal(isEmailDraftRequest("میرے لیے ایک ای میل لکھو"), true);
});

test("routes Gmail and explicit email-reply requests to draft creation", () => {
  for (const request of [
    "Gmail draft bana do",
    "Could you reply to this email saying I can join tomorrow?",
    "email ka jawab do",
    "اس ای میل کا جواب دو",
  ]) {
    assert.equal(classifyShortcutIntent(request), "assistant", request);
    assert.equal(isEmailDraftRequest(request), true, request);
  }
});

test("does not treat an email discussion as a request to create a draft", () => {
  assert.equal(isEmailDraftRequest("I got an email reply yesterday."), false);
});
