import assert from "node:assert/strict";
import test from "node:test";
import { formatAssistantCapabilities } from "../src/shared/assistantCapabilities.ts";
import {
  buildFallbackEmailBody,
  composeEmailDraftWithRetry,
  extractExplicitRecipients,
  deriveEmailSubject,
  hasUnclearRecipientAddress,
  normalizeEmailBody,
  parseSpokenEmailAddress,
  parseEmailDraftJson,
} from "../src/shared/emailDraft.ts";
import {
  computeContentFitWidth,
  isMetaReply,
  isNoSpeechTranscript,
  isWhisperPromptAllowed,
  shouldSkipDictationCleanup,
} from "../src/shared/voiceSafety.ts";
import {
  classifyAssistantIntent,
  detectVoiceLanguage,
  getAssistantAbilityQuestion,
} from "../src/shared/voiceIntent.ts";
import { parseAssistantMarkdown, stripAssistantMarkdown } from "../src/shared/assistantMarkdown.ts";
import { createGmailDraftAfterConfirmation } from "../src/main/gmailDraftConfirmation.ts";
import { captureSelectionWithClipboard } from "../src/main/clipboardSelection.ts";
import { runSelectionRewriteFlow } from "../src/main/selectionRewrite.ts";

const multilingualRequests = {
  english: [
    ["Draft an email to lee@example.com confirming tomorrow's meeting", "email_draft"],
    ["Email to lee@example.com hello", "email_draft"],
    ["Write a WhatsApp message saying I'm on my way", "short_message"],
    ["Write a cover letter for a software engineer role", "document"],
    ["Make this more professional: I'll reply tomorrow", "rewrite"],
    ["Summarize these notes: the launch moved to Friday", "summary"],
    ["Write a TypeScript function to sort these values", "code_prompt"],
    ["What can Voxly do for me?", "capabilities"],
    ["Why does this error happen?", "question"],
  ],
  "roman-urdu": [
    ["Email likho, lee@example.com ko kal ki meeting confirm karni hai", "email_draft"],
    ["is email par hello ki email likho arif zain 2499 at the rate gmail dot com", "email_draft"],
    ["WhatsApp message likho ke main raste mein hoon", "short_message"],
    ["Software engineer ki cover letter likho", "document"],
    ["Is text ko professional banao: main kal jawab dunga", "rewrite"],
    ["In notes ka khulasa banao", "summary"],
    ["JavaScript function ka code likho", "code_prompt"],
    ["Tum mere liye kya kar sakte ho?", "capabilities"],
    ["Aap kya kar sakte hain?", "capabilities"],
    ["Yeh error kyun aa raha hai?", "question"],
  ],
  urdu: [
    ["اس ای میل کا مسودہ لکھو", "email_draft"],
    ["واٹس ایپ پیغام لکھو کہ میں راستے میں ہوں", "short_message"],
    ["سافٹ ویئر انجینئر کی کور لیٹر لکھو", "document"],
    ["اس متن کو رسمی بناؤ", "rewrite"],
    ["ان نوٹس کا خلاصہ بناؤ", "summary"],
    ["جاوا اسکرپٹ کوڈ لکھو", "code_prompt"],
    ["آپ میرے لیے کیا کر سکتے ہیں؟", "capabilities"],
    ["یہ ایرر کیوں آ رہا ہے؟", "question"],
  ],
};

test("classifies supported assistant intents in English, Roman Urdu, and Urdu", () => {
  for (const [language, cases] of Object.entries(multilingualRequests)) {
    for (const [request, expectedIntent] of cases) {
      assert.equal(classifyAssistantIntent(request), expectedIntent, `${language}: ${request}`);
    }
  }
});

test("separates ability questions from actionable writing requests in all supported languages", () => {
  for (const [question, ability] of [
    ["Can you write an email?", "email"],
    ["kya tum mere liye email likh sakte ho", "email"],
    ["email likh sakte ho", "email"],
    ["کیا آپ ای میل لکھ سکتے ہیں؟", "email"],
    ["Can you write a message?", "message"],
    ["kya aap mere liye message likh sakte hain", "message"],
    ["کیا آپ پیغام لکھ سکتے ہیں؟", "message"],
    ["Can you summarize?", "summary"],
    ["kya tum summary bana sakte ho", "summary"],
    ["کیا آپ خلاصہ بنا سکتے ہیں؟", "summary"],
    ["Could you rewrite?", "rewrite"],
    ["text ko behtar kar sakte ho", "rewrite"],
    ["کیا آپ اسے بہتر بنا سکتے ہیں؟", "rewrite"],
  ]) {
    assert.equal(getAssistantAbilityQuestion(question), ability, question);
    assert.equal(classifyAssistantIntent(question), "question", question);
  }
  assert.equal(classifyAssistantIntent("Write an email to Zain about the meeting"), "email_draft");
  assert.equal(classifyAssistantIntent("Can you summarize these notes: launch moved to Friday"), "summary");
  assert.equal(classifyAssistantIntent("Could you rewrite this: I will reply tomorrow"), "rewrite");
  assert.equal(classifyAssistantIntent("Zain ko meeting ke baare mein email likho"), "email_draft");
  assert.equal(classifyAssistantIntent("زین کو میٹنگ کے بارے میں ای میل لکھیں"), "email_draft");
});

test("detects the spoken language without translating Roman Urdu or Urdu", () => {
  assert.equal(detectVoiceLanguage("Yar isko behtar banao"), "roman-urdu");
  assert.equal(detectVoiceLanguage("اسے بہتر بناؤ"), "urdu");
  assert.equal(detectVoiceLanguage("Make this clearer"), "english");
});

test("only keeps explicitly spoken recipient addresses and excludes the account address", () => {
  assert.equal(extractExplicitRecipients("Write a draft about tomorrow"), "");
  assert.equal(
    extractExplicitRecipients("Email lee@example.com and me at zain@example.com", "zain@example.com"),
    "lee@example.com",
  );
});

test("parses dictated email addresses with spacing, spoken markers, and digits", () => {
  for (const [spoken, expected] of [
    ["arifzain2499 at gmail dot com", "arifzain2499@gmail.com"],
    ["arif zain 2499 at the rate gmail dot com", "arifzain2499@gmail.com"],
    ["arifzain2499@gmail.com", "arifzain2499@gmail.com"],
    ["arifzain two four nine nine at the rate of gmail dot com", "arifzain2499@gmail.com"],
    ["arif zain do char nau nau at gmail dot com", "arifzain2499@gmail.com"],
    ["arif zain دو چار نو نو ایٹ دی ریٹ gmail ڈاٹ com", "arifzain2499@gmail.com"],
    ["arifzain ۲۴۹۹ ایٹ دی ریٹ جی میل ڈاٹ کام", "arifzain2499@gmail.com"],
    ["arifzain2499 ایٹ جی میل ڈاٹ کام", "arifzain2499@gmail.com"],
    ["arif underscore zain two four nine nine at sign g mail dot com", "arif_zain2499@gmail.com"],
    ["arif dash zain two four nine nine at gmail dot com", "arif-zain2499@gmail.com"],
  ]) {
    assert.equal(parseSpokenEmailAddress(spoken), expected, spoken);
    assert.equal(extractExplicitRecipients(spoken), expected, spoken);
  }
  assert.equal(
    extractExplicitRecipients("arif zain 2499 at the rate gmail dot com", "arifzain2499@gmail.com"),
    "",
    "the signed-in account is never used as the recipient",
  );
  assert.equal(parseSpokenEmailAddress("please write an email about tomorrow"), "");
  assert.equal(parseSpokenEmailAddress("Rfzain2499 at redgmail.com"), "");
  assert.equal(parseSpokenEmailAddress("arifzain2499 at the"), "");
  assert.equal(hasUnclearRecipientAddress("arifzain2499 at the"), true);
  assert.equal(extractExplicitRecipients("Rfzain2499 at redgmail.com"), "");
  assert.equal(hasUnclearRecipientAddress("arif at gmail dot"), true);
  assert.equal(hasUnclearRecipientAddress("please write an email about tomorrow"), false);
});

test("filters Whisper prompt echoes and short silent-audio hallucinations", () => {
  const clearSpeech = { durationMs: 2_000, rms: 0.08, peak: 0.3 };
  const silence = { durationMs: 250, rms: 0, peak: 0 };
  assert.equal(isNoSpeechTranscript("", "", clearSpeech), true);
  assert.equal(isNoSpeechTranscript("Zean Arif Gmail", "Zean Arif Gmail", clearSpeech), true);
  assert.equal(isNoSpeechTranscript("Preserve names, and", "Zean Arif Gmail", silence), true);
  assert.equal(isNoSpeechTranscript("Thanks for watching", "", silence), true);
  assert.equal(isNoSpeechTranscript("The team meets tomorrow", "Zean Arif Gmail", clearSpeech), false);
  assert.equal(isWhisperPromptAllowed(clearSpeech), true);
  assert.equal(isWhisperPromptAllowed(silence), false);
});

test("guards LLM meta replies and skips cleanup for one-word dictation", () => {
  assert.equal(isMetaReply("Could you please provide the text you'd like cleaned?"), true);
  assert.equal(isMetaReply("I'm ready to help. What would you like me to do?"), true);
  assert.equal(isMetaReply("The meeting starts at noon."), false);
  assert.equal(shouldSkipDictationCleanup("hello"), true);
  assert.equal(shouldSkipDictationCleanup(""), true);
  assert.equal(shouldSkipDictationCleanup("hello there"), false);
});

test("computes content-fit overlay widths while reserving space for the action row", () => {
  const short = computeContentFitWidth({
    contentWidth: 180,
    actionsWidth: 260,
    horizontalPadding: 36,
  });
  assert.ok(short >= 320 && short <= 420);
  assert.equal(computeContentFitWidth({
    contentWidth: 1_200,
    actionsWidth: 600,
    horizontalPadding: 36,
  }), 680);
  assert.equal(computeContentFitWidth({
    contentWidth: 180,
    actionsWidth: 350,
    horizontalPadding: 36,
  }), 386);
});

test("email cleanup adds only spoken greetings and one usable sign-off", () => {
  const body = normalizeEmailBody(
    "Zain ko hello ki email likho",
    "Dear Zain,\n\nI hope you are doing well.\n\n[Your Name]\nBest regards,\nRegards",
    "Arif",
  );
  assert.match(body, /^Dear Zain,/);
  assert.doesNotMatch(body, /\[[^\]]*]/);
  assert.equal((body.match(/Best regards,/g) ?? []).length, 1);
  assert.match(body, /Best regards,\nArif$/);

  const unnamed = normalizeEmailBody(
    "is email par hello ki email likho",
    "Hello,\n\n[Email purpose]\n\nRegards,\n[Your Name]",
  );
  assert.match(unnamed, /^Hello,/);
  assert.doesNotMatch(unnamed, /\[[^\]]*]|Your Name|Recipient name/);
  assert.equal((unnamed.match(/Best regards,/g) ?? []).length, 1);
  assert.doesNotMatch(unnamed, /Regards(?:,|\s*$)/g);
  assert.equal(
    deriveEmailSubject("is email par hello ki email likho arifzain2499 at gmail dot com", "[Email subject]"),
    "",
  );
  assert.equal(deriveEmailSubject("Zain ko product launch ke baare mein email likho"), "Product Launch");
});

test("retries invalid structured email output once, then returns a safe topic-based card", async () => {
  let attempts = 0;
  const draft = await composeEmailDraftWithRetry(
    "Write an email about the project launch",
    "",
    "Arif",
    async (attempt, previousInvalidResponse) => {
      attempts += 1;
      assert.equal(attempt, attempts - 1);
      if (attempt === 1) assert.equal(previousInvalidResponse, "not json");
      return "not json";
    },
  );
  assert.equal(attempts, 2);
  assert.equal(draft.to, "");
  assert.equal(draft.subject, "The Project Launch");
  assert.match(draft.body, /I am writing regarding the project launch/);
  assert.match(draft.body, /Best regards,\nArif$/);
  assert.doesNotMatch(draft.body, /\[[^\]]*]/);
  assert.equal((draft.body.match(/Best regards,/g) ?? []).length, 1);
  assert.equal(
    parseEmailDraftJson('{"to":"","subject":"Hello","body":"Please let me know your thoughts."}').body,
    "Please let me know your thoughts.",
  );
  assert.equal(parseEmailDraftJson('{"to":"","subject":"Hello","body":"Hi"}'), null);
  assert.equal(parseEmailDraftJson('{"to":"","subject":"Hello","body":"Best regards,"}'), null);
  assert.equal(parseEmailDraftJson('{"to":"","subject":"Hello","body":"Please let me know.","extra":true}'), null);
  assert.match(buildFallbackEmailBody("write an email about tomorrow"), /tomorrow/);
  assert.match(buildFallbackEmailBody("Zain ko product launch ke baare mein email likho"), /product launch/i);
});

test("safe assistant markdown parsing renders bold and lists and strips them for plain text", () => {
  const blocks = parseAssistantMarkdown(
    "A **bold** idea.\n\n1. **First:** detail\n2. Second item\n\n- One\n- Two",
  );
  assert.deepEqual(blocks.map((block) => block.type), [
    "paragraph",
    "ordered-list",
    "bullet-list",
  ]);
  assert.equal(blocks[0].children[1].type, "bold");
  const plain = stripAssistantMarkdown("A **bold** idea.\n\n1. **First:** detail\n- Second");
  assert.equal(plain, "A bold idea.\n\nFirst: detail\n\nSecond");
  assert.doesNotMatch(plain, /\*\*|^\s*[-*]\s|^\s*\d+[.)]\s/m);
});

test("does not create a Gmail draft unless the user confirms", async () => {
  let created = false;
  const result = await createGmailDraftAfterConfirmation(
    { to: "", subject: "Hello", body: "Hello,\n\n[Purpose]\n\nRegards" },
    async () => false,
    async () => {
      created = true;
      return { id: "draft-1", threadId: null, messageId: null };
    },
  );
  assert.equal(result.cancelled, true);
  assert.equal(result.draftId, null);
  assert.equal(created, false);
});

test("creates a Gmail draft only after explicit confirmation", async () => {
  const steps = [];
  const result = await createGmailDraftAfterConfirmation(
    { to: "lee@example.com", subject: "Hello", body: "Hello,\n\n[Purpose]\n\nRegards" },
    async () => { steps.push("confirm"); return true; },
    async () => {
      steps.push("create");
      return { id: "draft-1", threadId: null, messageId: null };
    },
  );
  assert.deepEqual(steps, ["confirm", "create"]);
  assert.equal(result.draftId, "draft-1");
  assert.equal(result.cancelled, false);
});

test("selection rewrite waits for approval and uses only the captured selection", async () => {
  let clipboard = "existing clipboard value";
  const mockedSelection = await captureSelectionWithClipboard(
    async () => clipboard,
    async () => { clipboard = ""; },
    async () => { clipboard = "Original selected text"; },
    async () => clipboard,
    async (snapshot) => { clipboard = snapshot; },
  );
  assert.equal(clipboard, "existing clipboard value");
  const observed = [];
  const result = await runSelectionRewriteFlow({
    instruction: "Make this more concise",
    selectedText: mockedSelection,
    approve: async (instruction, selectedText) => {
      observed.push(["approve", instruction, selectedText]);
      return true;
    },
    generate: async (instruction, selectedText) => {
      observed.push(["generate", instruction, selectedText]);
      return "Concise rewritten text";
    },
  });
  assert.equal(result, "Concise rewritten text");
  assert.deepEqual(observed, [
    ["approve", "Make this more concise", mockedSelection],
    ["generate", "Make this more concise", mockedSelection],
  ]);
  await assert.rejects(
    runSelectionRewriteFlow({
      instruction: "Fix grammar",
      selectedText: mockedSelection,
      approve: async () => false,
      generate: async () => "must not run",
    }),
    /approval is required/,
  );
});

test("capabilities answer lists only connected and enabled features", () => {
  const unavailable = {
    meetingDetectionEnabled: false,
    calendarConnected: false,
    gmailConnected: false,
    googleReconnectNeeded: true,
  };
  const english = formatAssistantCapabilities("english", unavailable);
  const romanUrdu = formatAssistantCapabilities("roman-urdu", unavailable);
  const urdu = formatAssistantCapabilities("urdu", unavailable);
  for (const answer of [english, romanUrdu, urdu]) {
    assert.match(answer, /Gmail|Google access|Google.*(?:kh|reconnect)|Google تک رسائی/iu);
    assert.doesNotMatch(answer, /Create Gmail drafts|Google Calendar|Detect meetings/i);
  }
  assert.match(english, /dictation/i);
  assert.match(romanUrdu, /saaf likhai/i);
  assert.match(urdu, /تحریر/u);
  assert.match(english, /Google access expired/i);
  assert.match(romanUrdu, /Google access khatam/i);
  assert.match(urdu, /Google تک رسائی ختم/u);
  const connected = formatAssistantCapabilities("english", {
    meetingDetectionEnabled: true,
    calendarConnected: true,
    gmailConnected: true,
    googleReconnectNeeded: false,
  });
  assert.match(connected, /Create Gmail drafts/);
  assert.match(connected, /Google Calendar/);
  assert.match(connected, /Detect meetings/);
  assert.doesNotMatch(connected, /reconnect/i);
});
