import { isEmailDraftRequest } from "./emailDraft.ts";

export type ShortcutIntent = "dictation" | "assistant" | "prompt";
export type VoiceLanguage = "english" | "roman-urdu" | "urdu";
export type ClassifiedAssistantIntent =
  | "dictation"
  | "greeting"
  | "email_draft"
  | "short_message"
  | "document"
  | "rewrite"
  | "summary"
  | "code_prompt"
  | "prompt_request"
  | "capabilities"
  | "question";

export type AssistantAbility = "email" | "message" | "summary" | "rewrite";

const abilityPatterns: Array<{ ability: AssistantAbility; pattern: RegExp }> = [
  {
    ability: "email",
    pattern: /\b(?:can|could|would)\s+you\s+(?:please\s+)?(?:write|draft|compose|create|make)\s+(?:me\s+)?(?:an?\s+)?(?:e-?mail|mail)\b|\b(?:can|could|would)\s+you\s+(?:write|draft|compose)\s+(?:an?\s+)?email\b|\b(?:kya\s+)?(?:(?:tum|aap|ap)\s+)?(?:(?:mere|meri)\s+liye\s+)?(?:e-?mail|mail)\s+(?:likh|bana)\s+sakt(?:e|i|ay)\s+(?:ho|hain|hai)\b|(?:کیا\s+)?(?:(?:آپ|تم)\s+)?(?:(?:میرے\s+لیے|میرے\s+لئے)\s+)?ای\s?میل\s+(?:لکھ|بنا)\s+سکتے\s+(?:ہیں|ہو)/iu,
  },
  {
    ability: "message",
    pattern: /\b(?:can|could|would)\s+you\s+(?:please\s+)?(?:write|draft|compose|create|make)\s+(?:me\s+)?(?:a\s+)?(?:short\s+)?(?:message|text|chat|dm)\b|\b(?:kya\s+)?(?:(?:tum|aap|ap)\s+)?(?:(?:mere|meri)\s+liye\s+)?(?:message|msg|paigham)\s+(?:likh|bana)\s+sakt(?:e|i|ay)\s+(?:ho|hain|hai)\b|(?:کیا\s+)?(?:(?:آپ|تم)\s+)?(?:پیغام|میسج)\s+(?:لکھ|بنا)\s+سکتے\s+(?:ہیں|ہو)/iu,
  },
  {
    ability: "summary",
    pattern: /\b(?:can|could|would)\s+you\s+(?:please\s+)?(?:summari[sz]e|make|write|create)\s*(?:a\s+)?(?:summary|notes?)?\b|\b(?:kya\s+)?(?:(?:tum|aap|ap)\s+)?(?:(?:mere|meri)\s+liye\s+)?(?:summary|khulasa|notes?)\s+(?:bana|likh)\s+sakt(?:e|i|ay)\s+(?:ho|hain|hai)\b|(?:کیا\s+)?(?:(?:آپ|تم)\s+)?(?:خلاصہ|نوٹس)\s+(?:بن(?:ا)?|لکھ)\s+سکتے\s+(?:ہیں|ہو)/iu,
  },
  {
    ability: "rewrite",
    pattern: /\b(?:can|could|would)\s+you\s+(?:please\s+)?(?:rewrite|rephrase|polish|proofread|improve|fix)\b|\b(?:kya\s+)?(?:(?:tum|aap|ap)\s+)?(?:(?:mere|meri)\s+liye\s+)?(?:rewrite|rephrase|text\s+ko\s+behtar)\s+(?:kar|bana)\s+sakt(?:e|i|ay)\s+(?:ho|hain|hai)\b|(?:کیا\s+)?(?:(?:آپ|تم)\s+)?(?:دوبارہ\s+لکھ|بہتر\s+بن|درست\s+کر)(?:ا)?\s+سکتے\s+(?:ہیں|ہو)/iu,
  },
];

function hasWritingDetails(text: string): boolean {
  return /:\s*\S/.test(text) ||
    /@[A-Z0-9._%+-]+\.[A-Z]{2,}\b/i.test(text) ||
    /\bto\s+[A-Z][\w'-]{1,}/.test(text) ||
    /\b(?!text\b|is\b|isko\b|iss\b|yeh\b|email\b|mail\b|message\b)[a-z][\w'-]*\s+(?:ko|par|pe)\b/i.test(text) ||
    /\b(?:about|regarding|concerning|topic\s+of|saying|ke\s+(?:bare|baare)\s+mein)\s+\S+/i.test(text) ||
    /(?:کے\s+بارے\s+میں|کے\s+متعلق|کے\s+لیے)\s*\S+/u.test(text);
}

export function getAssistantAbilityQuestion(text: string): AssistantAbility | null {
  if (hasWritingDetails(text)) return null;
  return abilityPatterns.find(({ pattern }) => pattern.test(text))?.ability ?? null;
}

const capabilityPatterns = [
  /\bwhat\s+can\s+(?:you|voxly)\s+do(?:\s+for\s+me)?\b/i,
  /\bwhat\s+are\s+(?:you|voxly)(?:'s)?\s+capabilities\b/i,
  /\b(?:your|voxly(?:'s)?)\s+capabilities\b/i,
  /\b(?:tum|aap|ap)\s+(?:(?:mere|meri|hamare)\s+liye\s+)?kya\s+kar\s+sakt(?:e|ay|i|a)\s+(?:ho|hain|hai)\b/i,
  /\b(?:mere|meri)\s+liye\s+(?:tum|aap|ap)\s+kya\s+kar\s+sakt(?:e|ay|i|a)\s+(?:ho|hain|hai)\b/i,
  /\b(?:tum|aap|ap)\s+kya\s+kya\s+kar\s+sakt(?:e|ay|i|a)\s+(?:ho|hain|hai)\b/i,
  /\bvoxly\s+kya\s+kar\s+sakta\s+hai\b/i,
  /\bvoxly\s+kya\s+karta\s+hai\b/i,
  /(?:آپ|تم|ووکسلی)(?:\s+میرے\s+لیے|\s+میرے\s+لئے)?\s+کیا\s+کر\s+سکتے\s+(?:ہیں|ہو)/u,
  /ووکسلی\s+کیا\s+کر\s+سکتا\s+ہے/u,
];

const rewritePatterns = [
  /\b(?:rewrite|rephrase|polish|proofread|edit|improve|fix\s+(?:the\s+)?grammar|correct\s+(?:the\s+)?grammar)\b/i,
  /\bmake\s+(?:this|it|that)\s+(?:more\s+)?(?:formal|professional|concise|shorter|clearer|polished)\b/i,
  /\b(?:is|iss|yeh)\s+(?:text|matn)\s+ko\s+(?:formal|professional|concise|short|behtar|saaf)\s+(?:banao|kar(?:o|na)?)\b/i,
  /\b(?:isko|is\s+ko|yeh|is)\s+(?:formal|professional|short|concise|behtar|saaf)\s+(?:banao|kar(?:o|na)?)\b/i,
  /\b(?:grammar|spelling)\s+(?:theek|sahi)\s+(?:kar(?:o|na)?|karo)\b/i,
  /(?:دوبارہ\s+لکھو|بہتر\s+بناؤ|درست\s+کرو|پروف\s+ریڈ|مختصر\s+کرو|رسمی\s+بناؤ|گرامر\s+درست)/u,
];

const documentPatterns = [
  /\b(?:cover\s+letter|long[- ]form|longer\s+document|article|proposal|report|essay)\b/i,
  /\b(?:write|draft|compose|create|make)\s+(?:me\s+)?(?:an?\s+)?(?:letter|document|article|proposal|report|essay)\b/i,
  /\b(?:cover\s+letter|lamba\s+(?:document|letter)|mazmoon|darkhwast|proposal)\b/i,
  /(?:کور\s+لیٹر|طویل\s+دستاویز|مضمون|تجویز|رپورٹ|درخواست\s+نامہ)/u,
];

const messagePatterns = [
  /\b(?:whatsapp|slack|chat|dm|text\s+message|short\s+message)\b/i,
  /\b(?:write|draft|compose|send|make)\s+(?:me\s+)?(?:a\s+)?(?:message|text|chat|dm)\b/i,
  /\b(?:message|msg|whatsapp|slack)\s+(?:likh(?:o|na)?|bana(?:o|na)?|bhej(?:o|na)?)\b/i,
  /(?:پیغام|میسج|واٹس\s?ایپ|چیٹ)\s+(?:لکھو|لکھیں|بناو|بناؤ|بھیجو)/u,
];

const codePatterns = [
  /\b(?:code|coding|program|script|technical\s+prompt|code\s+prompt|debug|bug\s+report)\b/i,
  /\b(?:typescript|javascript|python|java|c\+\+|c#|rust|go|sql)\s+(?:function|code|script|prompt)\b/i,
  /\b(?:write|create|make|build)\s+(?:an?\s+)?(?:\w+\s+)?(?:function|script)\b/i,
  /\b(?:write|create|make|explain|fix)\s+(?:me\s+)?(?:some\s+)?(?:code|a\s+script|a\s+function|a\s+technical\s+prompt)\b/i,
  /\b(?:code|coding|script|program)\s+(?:likh(?:o|na)?|banao|samjhao|theek\s+kar(?:o|na)?)\b/i,
  /(?:کوڈ|اسکرپٹ|پروگرام|بگ|ٹیکنیکل\s+پرومپٹ)\s*(?:لکھو|بناؤ|سمجھاؤ|درست\s+کرو)?/u,
];

const promptRequestPatterns = [
  /\b(?:write|make|create|give|generate)\s+(?:me\s+)?(?:(?:a|an|the)\s+)?prompt\b/i,
  /\bprompt\s+(?:likh(?:\s+(?:o|do|de)|o|do|de)|bana(?:\s+(?:o|do)|o|do)|de\s+do)\b/i,
  /\b(?:mujhe|mujhy|mujhay)\s+(?:(?:ek|aik)\s+)?prompt\s+(?:do|likh(?:o|do)|bana(?:o|do))\b/i,
  /(?:\u067e\u0631\u0627\u0645\u067e\u0679)\s*(?:\u0644\u06a9\u06be(?:\u0648|\u062f\u0648)?|\u0628\u0646\u0627(?:\u0624|\u0624\u06ba)?|\u062f\u0648)/u,
  /(?:\u0645\u062c\u06be\u06d2|\u0645\u062c\u06be\u06d0)\s*(?:\u0627\u06cc\u06a9\s+)?\u067e\u0631\u0627\u0645\u067e\u0679\s*\u062f\u0648/u,
];

const summaryPatterns = [
  /\b(?:summari[sz]e|summary|meeting\s+notes|notes\s+from|key\s+points|action\s+items)\b/i,
  /\b(?:make|write|create)\s+(?:me\s+)?(?:some\s+)?notes\b/i,
  /\b(?:khulasa|mukhtasar|meeting\s+ke\s+notes|notes\s+banao|summary\s+banao)\b/i,
  /(?:خلاصہ|اہم\s+نکات|میٹنگ\s+نوٹس|نوٹس\s+بناؤ|مختصر\s+کرو)/u,
];

const questionPatterns = [
  /\b(?:can|could|would)\s+you\b/i,
  /\b(?:what|why|how|who|when|where|which)\b/i,
  /\b(?:explain|tell me|help me|compare|find|search for|plan|recommend)\b/i,
  /\b(?:kya|kiya|kyun|kyu|kaise|kaisay|kaisa|kon|kab|kahan|batao|btao|samjhao|madad|kar sakte)\b/i,
  /(?:کیا|کیوں|کیسے|کیسا|کون|کب|کہاں|بتاؤ|بتائیں|سمجھاؤ|مدد|کر سکتے)/u,
];

export function classifyAssistantIntent(text: string): ClassifiedAssistantIntent {
  const request = text.trim();
  if (!request) return "dictation";
  if (isStandaloneGreeting(request)) return "greeting";
  if (capabilityPatterns.some((pattern) => pattern.test(request))) return "capabilities";
  if (getAssistantAbilityQuestion(request)) return "question";
  if (promptRequestPatterns.some((pattern) => pattern.test(request))) return "prompt_request";
  if (isEmailDraftRequest(request)) return "email_draft";
  if (rewritePatterns.some((pattern) => pattern.test(request))) return "rewrite";
  if (documentPatterns.some((pattern) => pattern.test(request))) return "document";
  if (messagePatterns.some((pattern) => pattern.test(request))) return "short_message";
  if (codePatterns.some((pattern) => pattern.test(request))) return "code_prompt";
  if (summaryPatterns.some((pattern) => pattern.test(request))) return "summary";
  if (/[?؟]/u.test(request) || questionPatterns.some((pattern) => pattern.test(request))) {
    return "question";
  }
  return "dictation";
}

export function isStandaloneGreeting(text: string): boolean {
  const normalized = text.trim().toLocaleLowerCase().replace(/[.!?,;:…]+$/u, "").replace(/\s+/gu, " ");
  return /^(?:hello|hi|hey|hey voxly|hello voxly|hi voxly|hi there|hey there|assalam(?:u)?\s+(?:o|wa)\s+alaikum|salam|salaam|assalamu alaikum|how are you|how's it going|how are things|what's up)$/u.test(normalized);
}

export function formatPersonalizedGreeting(profileName: string): string {
  const firstName = profileName.trim().split(/\s+/u)[0] ?? "";
  return firstName ? `Hello ${firstName}! How can I help you today?` : "Hello! How can I help you today?";
}

export function classifyShortcutIntent(text: string): ShortcutIntent {
  const intent = classifyAssistantIntent(text);
  if (intent === "dictation") return "dictation";
  if (intent === "prompt_request") return "prompt";
  return "assistant";
}

export function detectVoiceLanguage(text: string): VoiceLanguage {
  if (/[\u0600-\u06FF]/u.test(text)) return "urdu";
  if (/\b(?:yar|yaar|kya|kiya|kyun|kyu|kaise|kaisay|kaisa|kon|kab|kahan|batao|btao|samjhao|likho|likhna|banao|banado|mujhe|mujhy|mera|meri|aap|tum|hai|ho|chahiye|karna|krna|theek|sahi|shukriya|khulasa)\b/i.test(text)) {
    return "roman-urdu";
  }
  return "english";
}
