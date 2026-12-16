import assert from "node:assert/strict";
import test from "node:test";
import {
  shouldInterceptConversationEnter,
  shouldSubmitConversationEnter,
} from "../src/shared/conversationComposer.ts";

const enter = { key: "Enter", shiftKey: false, isComposing: false, keyCode: 13 };

test("conversation Enter submits nonempty messages but preserves Shift+Enter and IME input", () => {
  assert.equal(shouldInterceptConversationEnter(enter), true);
  assert.equal(shouldSubmitConversationEnter(enter, "hello", false), true);
  assert.equal(shouldInterceptConversationEnter({ ...enter, shiftKey: true }), false);
  assert.equal(shouldInterceptConversationEnter({ ...enter, isComposing: true }), false);
  assert.equal(shouldInterceptConversationEnter({ ...enter, keyCode: 229 }), false);
});

test("conversation Enter does not submit empty or already-sending messages", () => {
  assert.equal(shouldSubmitConversationEnter(enter, "", false), false);
  assert.equal(shouldSubmitConversationEnter(enter, "  \n  ", false), false);
  assert.equal(shouldSubmitConversationEnter(enter, "hello", true), false);
});
