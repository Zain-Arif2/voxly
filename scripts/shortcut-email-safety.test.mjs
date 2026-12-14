import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  buildFallbackEmailBody,
  composeEmailDraftWithRetry,
  deriveEmailSubject,
  extractExplicitRecipients,
  hasEmailFaithfulnessViolation,
} from "../src/shared/emailDraft.ts";
import { resolveEmailDraftRecipient } from "../src/main/contactMatcher.ts";
import {
  decideShortcutAutoInsert,
  OncePerSessionOperation,
} from "../src/shared/shortcutAutoInsert.ts";

const contacts = [
  { id: "zain", displayName: "Zain Arif", email: "zain@example.test", aliases: ["Zain", "زین"] },
  { id: "zain-ali", displayName: "Zain Ali", email: "ali@example.test", aliases: ["Zain"] },
  { id: "sara", displayName: "Sara Khan", email: "sara@example.test", aliases: ["سارہ"] },
];

test("shortcut insertion skips disabled or empty results and runs at most once per session", async () => {
  assert.equal(decideShortcutAutoInsert(false, "A dictated result"), "skip");
  assert.equal(decideShortcutAutoInsert(true, "  "), "skip");
  assert.equal(decideShortcutAutoInsert(true, "A dictated result"), "insert");

  const once = new OncePerSessionOperation();
  let calls = 0;
  const operation = async () => {
    calls += 1;
    return { status: "pasted", foregroundApp: "chrome.exe", message: "Inserted" };
  };
  const [first, concurrent, repeated] = await Promise.all([
    once.run("shortcut-1", operation),
    once.run("shortcut-1", operation),
    once.run("shortcut-1", operation),
  ]);
  assert.equal(calls, 1);
  assert.equal(first, concurrent);
  assert.equal(concurrent, repeated);
});

test("contact lookup resolves spoken names and aliases locally, including Urdu", () => {
  const draft = { to: "", subject: "Leave Request", body: "Please let me know if you need more details." };
  const oneMatch = resolveEmailDraftRecipient(draft, "Zain ko leave email likho", contacts.slice(0, 1));
  assert.equal(oneMatch.to, "zain@example.test");

  const severalMatches = resolveEmailDraftRecipient(draft, "Zain ko leave email likho", contacts);
  assert.deepEqual(severalMatches.recipientCandidates.map(({ id }) => id), ["zain", "zain-ali"]);
  assert.match(severalMatches.recipientNote, /Choose one/);

  const urduAlias = resolveEmailDraftRecipient(draft, "زین کو leave email likho", contacts.slice(0, 1));
  assert.equal(urduAlias.to, "zain@example.test");

  const unknownAddress = resolveEmailDraftRecipient(
    draft,
    "arifzain2499 at the",
    contacts,
  );
  assert.equal(unknownAddress.to, "");
  assert.equal(unknownAddress.heardAddress, "arifzain2499 at the");
  assert.match(unknownAddress.recipientNote, /Address not recognized/);
});

test("email subject and body stay grounded in the request", async () => {
  assert.equal(deriveEmailSubject("Write an email about leave"), "Leave Request");
  assert.equal(deriveEmailSubject("Can you write an email"), "");
  assert.match(buildFallbackEmailBody("Write an email about leave"), /request leave/i);
  assert.match(buildFallbackEmailBody("Write an email about leave"), /let me know if you need any additional details/i);

  const request = "Write an email about leave for 3 days";
  assert.equal(
    hasEmailFaithfulnessViolation(request, {
      subject: "Leave Request",
      body: "I am requesting leave for 5 days starting Monday.",
    }),
    true,
  );
  let attempts = 0;
  const draft = await composeEmailDraftWithRetry(request, "", "", async () => {
    attempts += 1;
    return JSON.stringify({
      to: "",
      subject: "Leave Request",
      body: "I am requesting leave for 5 days starting Monday.",
    });
  });
  assert.equal(attempts, 2);
  assert.equal(draft.subject, "Leave Request");
  assert.match(draft.body, /3 days/);
  assert.doesNotMatch(draft.body, /5 days|Monday/);
  assert.doesNotMatch(draft.body, /\[[^\]]+\]/);
});

test("contacts are resolved only after model generation and never included in the Groq request", async () => {
  const groq = await readFile(new URL("../src/main/groq.ts", import.meta.url), "utf8");
  assert.match(groq, /const draft = await composeEmailDraftWithRetry/);
  assert.match(groq, /const contacts: Contact\[\] = accountKey \? await this\.store\.getContacts\(accountKey\) : \[\]/);
  assert.match(groq, /return resolveEmailDraftRecipient\(draft, request, contacts\)/);
  assert.doesNotMatch(groq, /contacts\s*:\s*contacts|contacts\.map|JSON\.stringify\(contacts/);

  const google = await readFile(new URL("../src/main/google.ts", import.meta.url), "utf8");
  assert.doesNotMatch(google, /\/users\/me\/messages\/(?:send|trash|delete|modify)\b/i);
  assert.doesNotMatch(google, /\/users\/me\/drafts\/[^"`\s]+\/(?:send|trash|delete|modify)\b/i);
  assert.doesNotMatch(google, /\/v1\/v1\//);
  assert.match(google, /https:\/\/gmail\.googleapis\.com\/gmail\/v1/);
  assert.match(google, /\/users\/me\/drafts/);
});

test("source contains no Gmail message-send or destructive mailbox request", async () => {
  const sourceRoot = fileURLToPath(new URL("../src/", import.meta.url));
  const sources = [];
  async function collect(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await collect(path);
      else if (/\.(?:ts|tsx|js|jsx)$/.test(entry.name)) {
        sources.push(await readFile(path, "utf8"));
      }
    }
  }
  await collect(sourceRoot);
  const forbiddenCalls = [
    /(?:messages|drafts)\s*\.\s*send\s*\(/i,
    /(?:messages|drafts)\s*\.\s*(?:delete|trash|modify)\s*\(/i,
    /\/users\/me\/(?:messages\/(?:send|trash|delete|modify)|drafts\/[^"`\s]+\/(?:send|trash|delete|modify))\b/i,
  ];
  assert.equal(sources.some((source) => forbiddenCalls.some((pattern) => pattern.test(source))), false);
});

test("email address normalization strips command words and rejects malformed/corrupted domains", () => {
  assert.equal(
    extractExplicitRecipients("send to arifzain2499 at the red gmail dot com"),
    "arifzain2499@gmail.com",
  );
  assert.equal(extractExplicitRecipients("send2arifzain249@theredgmail.com"), "");
  assert.equal(extractExplicitRecipients("arifzain2499 at the"), "");
  assert.equal(extractExplicitRecipients("arifzain2499 at gmail dot com"), "arifzain2499@gmail.com");
});

test("empty or sign-off-only email body retries once and rejects draft creation", async () => {
  let attempts = 0;
  await assert.rejects(
    () =>
      composeEmailDraftWithRetry("Write an email about leave", "", "Arif", async () => {
        attempts += 1;
        return JSON.stringify({ to: "", subject: "Leave Request", body: "Best regards,\nArif" });
      }),
    /email_body_signoff_only/,
  );
  assert.equal(attempts, 2);

  const subject = deriveEmailSubject("Email Zain to thank him for helping with the release", "Checking In");
  assert.notEqual(subject, "(no subject)");
  assert.notEqual(subject, "Checking In");
  assert.ok(subject.length > 0);
});

test("Hindi is removed from speech options, prompts, and old settings migrate to Roman Urdu + English", async () => {
  const [contracts, workspacePages, groq, storeSource] = await Promise.all([
    readFile(new URL("../src/shared/contracts.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/renderer/src/pages/WorkspacePages.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/main/groq.ts", import.meta.url), "utf8"),
    readFile(new URL("../src/main/store.ts", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(contracts, /"hindi"|hi-IN/i);
  assert.doesNotMatch(workspacePages, /Hindi|hi-IN/i);
  assert.doesNotMatch(groq, /\bHindi\b|\bHinglish\b|"hi"|hi-IN/i);
  assert.match(groq, /\\u0900-\\u097F/);
  assert.match(groq, /transcribeSegment\(segment,\s*prompt,\s*"urdu"\)/);
  assert.match(storeSource, /isSpeechLanguage\(value\)\s*\?\s*value\s*:\s*"roman-urdu-english"/);
});
