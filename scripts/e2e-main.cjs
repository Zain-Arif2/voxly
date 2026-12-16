const path = require("node:path");
const { app } = require("electron");
const { DatabaseSync } = require("node:sqlite");
const { uIOhook } = require("uiohook-napi");

const userDataPath = process.env.VOXYLY_E2E_USER_DATA;
if (!userDataPath) throw new Error("VOXYLY_E2E_USER_DATA must point to an isolated test directory.");
if (typeof DatabaseSync !== "function" || typeof uIOhook?.start !== "function") {
  throw new Error("SQLite or uiohook-napi did not load in Electron's Node runtime.");
}
const databaseProbe = new DatabaseSync(":memory:");
databaseProbe.exec("CREATE TABLE runtime_probe (id INTEGER PRIMARY KEY);");
databaseProbe.close();

process.on("uncaughtException", (error) => {
  console.error("[VOXLY_E2E_UNCAUGHT]", error);
  process.exitCode = 1;
});
process.on("unhandledRejection", (reason) => {
  console.error("[VOXLY_E2E_UNHANDLED_REJECTION]", reason);
  process.exitCode = 1;
});

app.setPath("userData", userDataPath);
process.env.GROQ_API_KEY = "voxly-e2e-mock-key";
globalThis.__voxlyE2EGroqChatCalls = 0;
globalThis.__voxlyE2ETranscriptionPrompts = [];
globalThis.__voxlyE2EGmailCalls = [];
globalThis.__voxlyE2EGmailDraftShouldFail = false;
let e2eDraftSequence = 0;
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  const method = (init.method || "GET").toUpperCase();
  if (url.startsWith("https://gmail.googleapis.com/")) {
    let parsedBody = null;
    if (typeof init.body === "string") {
      try {
        parsedBody = JSON.parse(init.body);
      } catch {
        parsedBody = init.body;
      }
    }
    globalThis.__voxlyE2EGmailCalls.push({ method, url, body: parsedBody });
    if (globalThis.__voxlyE2EGmailDraftShouldFail) {
      return Response.json(
        { error: { code: 500, message: "Mocked Gmail API failure." } },
        { status: 500 },
      );
    }
    if (url === "https://gmail.googleapis.com/gmail/v1/users/me/drafts" && method === "POST") {
      e2eDraftSequence += 1;
      const draftId = `e2e-draft-${e2eDraftSequence}`;
      return Response.json({
        id: draftId,
        message: { id: `e2e-message-${e2eDraftSequence}`, threadId: `e2e-thread-${e2eDraftSequence}` },
      });
    }
    const draftGetMatch = url.match(/^https:\/\/gmail\.googleapis\.com\/gmail\/v1\/users\/me\/drafts\/([^/?#]+)$/);
    if (draftGetMatch && method === "GET") {
      const draftId = decodeURIComponent(draftGetMatch[1]);
      return Response.json({
        id: draftId,
        message: { id: `e2e-message-${e2eDraftSequence}`, threadId: `e2e-thread-${e2eDraftSequence}` },
      });
    }
    return Response.json({ error: { code: 404, message: "Mocked Gmail endpoint not found." } }, { status: 404 });
  }
  if (url.endsWith("/audio/transcriptions")) {
    const file = init.body?.get?.("file");
    const marker = file && typeof file.text === "function" ? await file.text() : "";
    globalThis.__voxlyE2ETranscriptionPrompts.push({
      marker: marker.trim(),
      hasPrompt: Boolean(init.body?.get?.("prompt")),
    });
    const transcripts = {
      E2E_DICTATION: "Dictation smoke test",
      E2E_EMAIL: "arifzain2499 at gmail dot com hello ki email likho",
      E2E_LONG_LIST: "What are 10 useful tips for staying focused?",
      E2E_CAPABILITIES: "What can Voxly do for me?",
      E2E_PROMPT_REQUEST: "Write me a prompt to make the copy button smaller",
      E2E_GREETING: "Hello",
      E2E_SILENT: "Preserve names, and",
      E2E_MEETING_BUSY: "Hello",
      E2E_MEETING_SHORT: "Hello",
      E2E_MEETING_LONG: "Aaj team ne SQLite migration ka plan discuss kiya aur additive schema changes par agree kiya. Arif Friday tak migration tests prepare karega. Sab log release se pehle compatibility issues review karenge. Team ne existing account data protect karne aur summary processing fail hone par retry available rakhne ka decision liya.",
      E2E_MEETING_AUTO_URDU: "Aaj team ne SQLite migration ka plan discuss kiya aur additive schema changes par agree kiya. Arif Friday tak migration tests prepare karega. Sab log release se pehle compatibility issues review karenge. Team ne existing account data protect karne aur summary processing fail hone par retry available rakhne ka decision liya.",
      E2E_DEVANAGARI: init.body?.get?.("language") === "ur"
        ? "Assalam o alaikum, yeh ek Urdu test hai."
        : "नमस्ते, यह एक परीक्षण है",
    };
    const text = transcripts[marker.trim()];
    if (!text) throw new Error("The E2E transcription marker was not recognized.");
    return Response.json({ text });
  }
  if (url.endsWith("/chat/completions")) {
    globalThis.__voxlyE2EGroqChatCalls += 1;
    const request = typeof init.body === "string" ? JSON.parse(init.body) : {};
    const isStructured = request.response_format?.type === "json_object";
    const userText = request.messages?.findLast?.((message) => message.role === "user")?.content ?? "";
    const systemText = request.messages?.find?.((message) => message.role === "system")?.content ?? "";
    const isVoicePrompt = systemText.includes("Turn only the user's request into one concise, cohesive, ready-to-paste paragraph prompt.");
    const isMeetingSummary = userText.includes("Summarize the meeting using only the transcript below.");
    if (isMeetingSummary) await new Promise((resolve) => setTimeout(resolve, 6000));
    if (!isMeetingSummary && userText.includes("E2E_CONVERSATION_SEND")) {
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
    const content = isMeetingSummary
      ? JSON.stringify({
          title: "SQLite Migration Plan Review",
          tldr: "The team agreed to keep the additive migration and protect existing account data.",
          keyPoints: ["The migration remains additive."],
          decisions: ["Existing account data will be preserved."],
          actionItems: [{ task: "Prepare migration tests by Friday.", owner: "Arif" }],
          openQuestions: [],
          noteOnTranscriptQuality: "",
        })
      : isVoicePrompt
      ? JSON.stringify({
          goal: "Make the copy button smaller.",
          context: "The user wants a smaller copy button.",
          requirements: "Reduce the button size.",
          constraints: "",
          doneWhen: "The button is visibly smaller.",
          assumption: "No file or component names were provided; keep those choices open.",
        })
      : isStructured
      ? JSON.stringify({
          to: "",
          subject: "Ignored generated subject",
          body: "I hope you are doing well. I wanted to get in touch and say hello. I look forward to hearing from you.",
        })
      : userText.includes("10 useful tips")
        ? [
            "1. **Choose one priority:** Decide the single task that matters most before opening distractions.",
            "2. **Work in short blocks:** Use focused intervals and take a brief break between them.",
            "3. **Silence notifications:** Turn off alerts that are not necessary for the current task.",
            "4. **Clear your workspace:** Keep only the materials needed for the next piece of work nearby.",
            "5. **Write a short plan:** Break a large goal into small actions that you can complete.",
            "6. **Use a visible timer:** Let a timer mark a clear start and stop for each focus session.",
            "7. **Take movement breaks:** Stand, stretch, or walk briefly to refresh your attention.",
            "8. **Keep water nearby:** A simple routine can reduce avoidable interruptions.",
            "9. **Batch similar tasks:** Group messages and administrative work into planned windows.",
            "10. **Review your progress:** Note what worked and adjust the next focus session.",
          ].join("\n")
        : userText.includes("Return only a concise English TLDR")
          ? "The team agreed to keep the additive migration."
          : userText.includes("Assalam o alaikum, yeh ek Urdu test hai.")
            ? "Assalam o alaikum, yeh ek Urdu test hai."
            : "Dictation smoke test";
    if (request.stream) {
      return new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`,
        { headers: { "Content-Type": "text/event-stream" } },
      );
    }
    return Response.json({
      choices: [{
        message: { content },
      }],
    });
  }
  return Response.json({ error: "Unmocked network access is disabled in Voxly E2E tests." }, { status: 599 });
};
require(path.join(__dirname, "..", "out", "main", "index.js"));
