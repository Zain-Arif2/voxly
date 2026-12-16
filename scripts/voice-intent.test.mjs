import assert from "node:assert/strict";
import test from "node:test";
import { classifyAssistantIntent, classifyShortcutIntent, formatPersonalizedGreeting, isStandaloneGreeting } from "../src/shared/voiceIntent.ts";
import { isEmailDraftRequest } from "../src/shared/emailDraft.ts";

test("keeps ordinary dictated text on the paste path", () => {
  assert.equal(classifyShortcutIntent("Good morning, the meeting starts at nine."), "dictation");
});

test("routes standalone English and Roman Urdu greetings to the assistant", () => {
  for (const greeting of ["hello", "HELLO!", "hi.", "hey voxly", "Hello Voxly!", "salam", "Assalam o alaikum.", "hi there?", "How are you?"]) {
    assert.equal(isStandaloneGreeting(greeting), true, greeting);
    assert.equal(classifyAssistantIntent(greeting), "greeting", greeting);
    assert.equal(classifyShortcutIntent(greeting), "assistant", greeting);
  }
  for (const sentence of ["Hello, the meeting starts at nine.", "Hi there, please take a seat.", "I said hello to Zain."]) {
    assert.equal(isStandaloneGreeting(sentence), false, sentence);
    assert.equal(classifyShortcutIntent(sentence), "dictation", sentence);
  }
});

test("formats a first name for personalized greetings and falls back when blank", () => {
  assert.equal(formatPersonalizedGreeting("Zain Arif"), "Hello Zain! How can I help you today?");
  assert.equal(formatPersonalizedGreeting("Zain"), "Hello Zain! How can I help you today?");
  assert.equal(formatPersonalizedGreeting("  "), "Hello! How can I help you today?");
});

test("routes English questions and requests to the assistant", () => {
  assert.equal(classifyShortcutIntent("Can you explain this in simple words?"), "assistant");
  assert.equal(classifyShortcutIntent("Write an email with subject hello"), "assistant");
});

test("routes explicit prompt requests in English, Roman Urdu, and Urdu script to Prompt mode", () => {
  for (const request of [
    "Write me a prompt to make a copy button smaller",
    "Make a prompt for a smaller copy button",
    "prompt likh do copy button chota karne ke liye",
    "prompt banao copy button ke liye",
    "mujhe ek prompt do",
    "\u067e\u0631\u0627\u0645\u067e\u0679 \u0644\u06a9\u06be \u062f\u0648",
    "\u0645\u062c\u06be\u06d2 \u0627\u06cc\u06a9 \u067e\u0631\u0627\u0645\u067e\u0679 \u062f\u0648",
  ]) {
    assert.equal(classifyAssistantIntent(request), "prompt_request", request);
    assert.equal(classifyShortcutIntent(request), "prompt", request);
  }
});

test("ordinary questions and dictated instructions are not prompt requests", () => {
  assert.equal(classifyShortcutIntent("How do I make the copy button smaller?"), "assistant");
  assert.equal(classifyAssistantIntent("Make the copy button smaller"), "dictation");
  assert.equal(classifyShortcutIntent("The prompt is in the document."), "dictation");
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
