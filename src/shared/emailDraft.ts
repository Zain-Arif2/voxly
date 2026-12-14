export function isEmailDraftRequest(text: string): boolean {
  const mentionsEmail = /\b(?:e-?mail|mail|gmail)\b|ای\s?میل/iu.test(text);
  const asksToCompose =
    /\b(?:write|draft|compose|create|make|likh(?:o|na)?|bana(?:o|na)?|tayyar(?:\s+kar(?:o|na)?)?)\b|(?:لکھو|لکھیں|لکھ|بناؤ|بناؤ|بنا دو|تیار کرو)/iu.test(text) ||
    /^\s*(?:email|e-?mail|gmail|mail)\s+(?:to\b|[^\s,;]+@[^\s,;]+)/i.test(text);
  const asksToReply =
    /^(?:(?:please|hey|can you|could you|would you)\s+)*(?:reply|respond)\s+(?:to|on)\s+(?:(?:this|that|the|my|an?)\s+)?(?:e-?mail|mail|gmail)\b/i.test(text) ||
    /^(?:(?:is|ye|us)\s+)?(?:e-?mail|mail|gmail)\s+(?:ka|ki|ke)\s+(?:reply|jawab)\s+(?:likh(?:o|na)?|de(?:\s+do)?|do|bana(?:o|na)?|karo|kar do)\b/iu.test(text) ||
    /^(?:(?:اس|یہ)\s+)?ای\s?میل\s+(?:کا|کی|کے)\s+(?:جواب\s+(?:لکھو|لکھیں|دو|دیں)|ریپلائی\s+(?:لکھو|لکھیں|دو|دیں))/u.test(text);
  if (!mentionsEmail || (!asksToCompose && !asksToReply)) return false;
  const asksCapability = /\b(?:can|could|would)\s+you\s+(?:please\s+)?(?:write|draft|compose|create|make)\b|\b(?:kya\s+)?(?:(?:tum|aap|ap)\s+)?(?:e-?mail|mail)\s+(?:likh|bana)\s+sakt(?:e|i|ay)\s+(?:ho|hain|hai)\b|(?:کیا\s+)?(?:(?:آپ|تم)\s+)?ای\s?میل\s+(?:لکھ|بنا)\s+سکتے\s+(?:ہیں|ہو)/iu.test(text);
  const hasDraftDetails =
    Boolean(extractEmailTopic(text) || extractRecipientName(text) || extractExplicitRecipients(text)) ||
    /\bsubject\s*[:=]\s*\S+/i.test(text);
  return !asksCapability || hasDraftDetails;
}

export function formatEmailDraft(to: string, subject: string, body: string): string {
  return `${to.trim() ? `To: ${to.trim()}\n` : ""}Subject: ${subject.trim()}\n\n${body.trim()}`;
}

export function buildGmailDraftsUrl(accountEmail?: string | null): string {
  const clean = accountEmail?.trim();
  if (!clean || /[/?#\\]/.test(clean) || /\s/.test(clean)) {
    return "https://mail.google.com/mail/u/0/#drafts";
  }
  return `https://mail.google.com/mail/u/${encodeURI(clean)}/#drafts`;
}

const STRICT_EMAIL_PATTERN =
  /^[A-Z0-9]+(?:[._%+-][A-Z0-9]+)*@(?:[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?\.)+[A-Z]{2,63}$/i;

const spokenDigitMap: Record<string, string> = {
  zero: "0",
  oh: "0",
  one: "1",
  won: "1",
  two: "2",
  too: "2",
  three: "3",
  four: "4",
  for: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  sifr: "0",
  ek: "1",
  aik: "1",
  do: "2",
  teen: "3",
  char: "4",
  chaar: "4",
  paanch: "5",
  panch: "5",
  chhe: "6",
  che: "6",
  saat: "7",
  aath: "8",
  nau: "9",
  "صفر": "0",
  "ایک": "1",
  "دو": "2",
  "تین": "3",
  "چار": "4",
  "پانچ": "5",
  "چھ": "6",
  "سات": "7",
  "آٹھ": "8",
  "نو": "9",
};

const localPartBoundaries = new Set([
  "a", "an", "and", "at", "compose", "draft", "email", "for", "gmail",
  "hello", "is", "likho", "likhna", "likhein", "mail", "make", "par", "pe", "please",
  "write", "ko", "ke", "liye", "bhejo", "address", "email", "کے", "کی", "کو",
  "کےلیے", "پہ", "پر", "ایمیل", "ای", "میل", "ایڈریس",
  "send", "send2", "send2arif", "to", "the", "red",
]);

const commonDomains: Record<string, string> = {
  gmail: "gmail.com",
  googlemail: "gmail.com",
  "جی میل": "gmail.com",
  yahoo: "yahoo.com",
  "یاہو": "yahoo.com",
  outlook: "outlook.com",
  "آؤٹ لک": "outlook.com",
  آؤٹلوک: "outlook.com",
  hotmail: "hotmail.com",
  "ہاٹ میل": "hotmail.com",
  icloud: "icloud.com",
  "آئی کلاؤڈ": "icloud.com",
};

function normalizeSpokenEmailText(text: string): string {
  const urduDigits: Record<string, string> = {
    "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4",
    "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
    "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4",
    "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
  };
  return text
    .replace(/[۰-۹٠-٩]/g, (digit) => urduDigits[digit] ?? digit)
    .replace(/\bsend\s*2(?:\s+|$)/gi, " ")
    .replace(/\bsend2([a-z])/gi, "$1")
    .replace(/\b(?:send\s+to|send\s+two|send\s+2|email\s+to|mail\s+to|bhejo|ko)\b/gi, " ")
    .replace(/\bat\s+the\s+red\b/gi, " @ ")
    .replace(/\b(?:the\s+red\s+)?gmail(?:\s+dot\s+com)?\b/gi, "gmail")
    .replace(/\b(at\s+the\s+rate(?:\s+of)?|at\s+rate(?:\s+of)?)\b/gi, " @ ")
    .replace(/\bat\s+sign\b/gi, " @ ")
    .replace(/\b(at)\b/gi, " @ ")
    .replace(/(?:ایٹ|اٹ)\s+دی\s+ریٹ(?:\s+آف)?|(?:ایٹ|اٹ)\s+ریٹ/gu, " @ ")
    .replace(/(?:ایٹ|اٹ)(?=\s|$)/gu, " @ ")
    .replace(/\bunderscore\b|انڈر\s*سکور/giu, " _ ")
    .replace(/\b(?:dash|hyphen)\b|ڈیش/giu, " - ")
    .replace(/جی\s*میل/gu, "gmail")
    .replace(/\bg\s+mail\b/gi, "gmail")
    .replace(/یاہو/gu, "yahoo")
    .replace(/آؤٹ\s*لک|آؤٹلوک/gu, "outlook")
    .replace(/ہاٹ\s*میل/gu, "hotmail")
    .replace(/آئی\s*کلاؤڈ/gu, "icloud")
    .replace(/\b(?:dot|point|period)\b/gi, " . ")
    .replace(/ڈاٹ\s*کام/gu, " . com ")
    .replace(/ڈاٹ|نقطہ/gu, " . ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeDigitWords(value: string): string {
  return value
    .split(/\s+/)
    .map((token) => spokenDigitMap[token.toLowerCase()] ?? token)
    .join("");
}

function normalizeEmailDomain(value: string): string {
  const compact = value.replace(/\s+/g, "").replace(/[.,!?;:]+$/g, "").toLowerCase();
  if (commonDomains[compact]) return commonDomains[compact];
  if (compact === "کام") return "com";
  if (compact === "نیٹ") return "net";
  if (compact === "آرگ") return "org";
  if (commonDomains[compact.split(".")[0]] && !compact.includes(".")) {
    return commonDomains[compact];
  }
  return compact;
}

export function parseSpokenEmailAddress(text: string): string {
  const normalized = normalizeSpokenEmailText(text);
  const atIndexes = [...normalized.matchAll(/@/g)].map((match) => match.index);
  for (const atIndex of atIndexes) {
    if (atIndex === undefined) continue;
    const preceding = normalized.slice(0, atIndex).split(/[,;:\n!?]/).pop() ?? "";
    const localTokens = preceding.trim().split(/\s+/).filter(Boolean);
    let boundaryIndex = -1;
    for (let index = 0; index < localTokens.length; index += 1) {
      if (localPartBoundaries.has(localTokens[index].toLowerCase())) boundaryIndex = index;
    }
    const candidateTokens = localTokens.slice(boundaryIndex + 1).slice(-10);
    const local = normalizeDigitWords(candidateTokens.join(" "))
      .replace(/[^a-z0-9._%+-]/gi, "");
    if (!local || local.length > 64) continue;

    const afterAt = normalized.slice(atIndex + 1).trim();
    if (/\b(?:gmail|googlemail|yahoo|outlook|hotmail|icloud)\s+\.\s*$/i.test(afterAt)) continue;
    const domainTokens = afterAt.split(/\s+/).filter(Boolean).slice(0, 5);
    for (let length = 1; length <= domainTokens.length; length += 1) {
      const domain = normalizeEmailDomain(domainTokens.slice(0, length).join(""));
      const candidate = `${local}@${domain}`;
      if (isExplicitlyValidEmail(candidate)) return candidate.toLowerCase();
    }
  }
  return "";
}

export function extractExplicitRecipients(request: string, accountEmail = ""): string {
  const accountAddress = accountEmail.trim().toLowerCase();
  const addresses = [...new Set([
    ...request.match(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi) ?? [],
    parseSpokenEmailAddress(request),
  ].filter(isExplicitlyValidEmail))];
  return [...new Set(addresses.filter((address) => address.toLowerCase() !== accountAddress))]
    .join(", ");
}

export function extractRecipientName(request: string): string {
  const english = [...request.matchAll(/\b(?:email|e-mail|mail)\s+to\s+([A-Za-z][A-Za-z'-]*)/gi)].at(-1)?.[1];
  const romanUrdu = [...request.matchAll(
    /\b([A-Za-z][A-Za-z'-]*)\s+(?:ko|par|pe|ke\s+liye)\b/gi,
  )].map((match) => match[1]).reverse().find(isLikelyRecipientName);
  const urdu = [...request.matchAll(
    /([\u0621-\u064A\u067E\u0686\u0698\u06A9\u06AF\u06CC\u06D2\u06C1]{2,})\s+(?:کو|کے\s+لیے|کے\s+لئے|پر|پہ)/gu,
  )].map((match) => match[1]).reverse().find(isLikelyRecipientName);
  const name = (english && isLikelyRecipientName(english) ? english : "") || romanUrdu || urdu || "";
  return name
    .split(/\s+/)
    .map((part) => part ? `${part[0].toLocaleUpperCase()}${part.slice(1)}` : "")
    .join(" ")
    .trim();
}

export function hasUnclearRecipientAddress(request: string): boolean {
  if (extractExplicitRecipients(request)) return false;
  return /@|\b(?:at\s+(?:the\s+rate(?:\s+of)?\s+)?(?:gmail|googlemail|yahoo|outlook|hotmail|icloud|[a-z0-9][a-z0-9._+-]*))\b|\b(?:dot|point|period)\s+(?:com|net|org|co)\b|\bat\s+(?:the\s+)?$|(?:ایٹ(?:\s+دی\s+ریٹ)?|اٹ(?:\s+دی\s+ریٹ)?|ڈاٹ\s*(?:کام|نیٹ|آرگ)|جی\s*میل)/iu.test(request.trim());
}

function isExplicitlyValidEmail(address: string): boolean {
  const normalized = address.trim();
  if (!STRICT_EMAIL_PATTERN.test(normalized)) return false;
  const domain = normalized.split("@")[1]?.toLowerCase() ?? "";
  if (/^(?:red|read|the|send|to)/i.test(domain) ||
      /(?:red|read|send|to)gmail/i.test(domain)) return false;
  const knownProviders = new Set([
    "gmail.com", "outlook.com", "hotmail.com", "yahoo.com",
    "icloud.com", "live.com", "proton.me", "protonmail.com",
  ]);
  return knownProviders.has(domain) ||
    (domain.includes(".") && /^[a-z0-9.-]+\.[a-z]{2,63}$/i.test(domain));
}

export function deriveEmailSubject(request: string, modelSubject = ""): string {
  const explicitSubject = request.match(/\bsubject\s*[:=]\s*(.+?)(?:[,.;!?]|$)/i)?.[1]?.trim();
  const topic = (extractEmailTopic(request) || explicitSubject || "")
    .replace(/\s+(?:for|on|starting|from)\s+(?:(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+)?(?:days?|weeks?|months?|years?|hours?|nights?|today|tomorrow|yesterday|next|this|last|monday|tuesday|wednesday|thursday|friday|saturday|sunday|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|\d{1,2}(?:st|nd|rd|th)?).*$/i, "")
    .trim();
  if (topic) {
    if (/^leave$/i.test(topic)) return "Leave Request";
    const title = topic
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 6)
      .map((word) => `${word[0].toLocaleUpperCase()}${word.slice(1)}`)
      .join(" ");
    const subject = title.split(/\s+/).length === 1 && title.toLowerCase() === "leave"
      ? "Leave Request"
      : title;
    if (subject.split(/\s+/).length >= 2 && subject.split(/\s+/).length <= 6) return subject;
  }

  const cleanedModelSubject = modelSubject
    .replace(/[\r\n]+/g, " ")
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();
  const modelWords = cleanedModelSubject.split(/\s+/).filter(Boolean);
  if (
    cleanedModelSubject &&
    !/^(?:\(no subject\)|no subject|checking in)$/i.test(cleanedModelSubject) &&
    modelWords.length >= 2 &&
    modelWords.length <= 6 &&
    !hasEmailFaithfulnessViolation(request, { subject: cleanedModelSubject, body: "" })
  ) {
    return cleanedModelSubject;
  }

  const commandWords = new Set([
    "a", "an", "and", "at", "can", "com", "compose", "could", "create", "dot", "draft", "email", "e-mail",
    "for", "gmail", "hotmail", "i", "icloud", "is", "ke", "ki", "ka", "ko", "likh", "likhein", "likhna", "likho",
    "live", "liye", "mail", "make", "me", "mein", "my", "outlook", "please", "proton", "protonmail", "rate",
    "red", "send", "sign", "the", "to", "would", "write", "yahoo",
    "banao", "banana", "bhejo", "par", "pe", "ek", "aik", "tayyar", "karo",
  ]);
  const fallbackWords = request
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, " ")
    .replace(/\b[A-Z0-9._%+-]+\s+at\s+(?:the\s+(?:rate|red)\s+)?[A-Z0-9.-]+(?:\s+dot\s+[A-Z]{2,})?\b/gi, " ")
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .split(/\s+/)
    .map((word) => word.trim())
    .filter((word) => word && !commandWords.has(word.toLowerCase()));
  if (fallbackWords.length === 1 && fallbackWords[0].toLowerCase() === "leave") {
    return "Leave Request";
  }
  if (fallbackWords.length >= 2) {
    return fallbackWords
      .slice(0, 6)
      .map((word) => `${word[0].toLocaleUpperCase()}${word.slice(1)}`)
      .join(" ");
  }
  return "";
}

function extractEmailTopic(request: string): string {
  const topic = request.match(/(?:\babout\b|\bregarding\b|\bconcerning\b)\s+(.+)/iu)?.[1] ??
    request.match(/\b(?:email|e-?mail|mail)\s+(?:request\s+)?for\s+(.+)/iu)?.[1] ??
    request.match(/\b(.+?)\s+ke\s+(?:bare|baare)\s+mein\b/iu)?.[1] ??
    request.match(/(.+?)\s+کے\s+(?:بارے\s+میں|متعلق)/u)?.[1] ??
    "";
  return topic
    .replace(/^(?:write|draft|compose|create|make)\s+(?:an?\s+)?(?:e-?mail|mail)\s+/i, "")
    .replace(/^(?:[\p{L}\w'-]+\s+ko\s+)+/iu, "")
    .replace(/^(?:[\u0621-\u064A\u067E\u0686\u0698\u06A9\u06AF]+\s+کو\s*)+/u, "")
    .replace(/\s+(?:to|ko|at|please)\s+\S.*$/i, "")
    .replace(/\s+(?:email|e-?mail|likho|likhna|likhein|bana(?:o|na)?)\b.*$/i, "")
    .replace(/[\s.,!?]+$/g, "")
    .trim()
    .slice(0, 160);
}

export function buildFallbackEmailBody(request: string, displayName = ""): string {
  return normalizeEmailBody(request, fallbackRequestBody(request), displayName);
}

export interface ParsedEmailDraft {
  to: string;
  subject: string;
  body: string;
}

export function parseEmailDraftJson(raw: string): ParsedEmailDraft | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const fields = parsed as Record<string, unknown>;
  const keys = Object.keys(fields).sort();
  if (
    keys.length !== 3 ||
    keys[0] !== "body" ||
    keys[1] !== "subject" ||
    keys[2] !== "to" ||
    typeof fields.to !== "string" ||
    typeof fields.subject !== "string" ||
    typeof fields.body !== "string" ||
    !fields.body.trim() ||
    fields.subject.length > 500 ||
    fields.body.length > 20_000
  ) {
    return null;
  }
  if (!hasUsableEmailBody(fields.body)) return null;
  return {
    to: fields.to.trim(),
    subject: fields.subject.trim(),
    body: fields.body.trim(),
  };
}

export function hasUsableEmailBody(body: unknown): body is string {
  if (typeof body !== "string") return false;
  const withoutGreetingOrClosing = body
    .replace(/\b(?:hello|hi|dear(?:\s+[^,\n]+)?|good\s+(?:morning|afternoon|evening))\b[,!:. ]*/gi, "")
    .replace(/\b(?:best\s+regards|kind\s+regards|regards|warm\s+regards|sincerely|yours\s+truly|best|thanks|thank\s+you)\b[,!:. ]*/gi, "")
    .replace(/[\s.,!?;:()[\]-]/g, "");
  return withoutGreetingOrClosing.length >= 8;
}

export async function composeEmailDraftWithRetry(
  request: string,
  accountEmail: string,
  profileName: string,
  generate: (attempt: number, previousInvalidResponse?: string, validationError?: string) => Promise<string>,
): Promise<ParsedEmailDraft> {
  const to = extractExplicitRecipients(request, accountEmail);
  let previousInvalidResponse: string | undefined;
  let validationError = "";
  let signOffOnlyFailure = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const raw = await generate(attempt, previousInvalidResponse, validationError || undefined);
    let rawBody: unknown;
    try {
      const rawObject = JSON.parse(raw);
      rawBody = typeof rawObject === "object" && rawObject !== null
        ? (rawObject as Record<string, unknown>).body
        : undefined;
    } catch {
      rawBody = undefined;
    }
    if (rawBody !== undefined && !hasUsableEmailBody(rawBody)) {
      signOffOnlyFailure = true;
    }
    const parsedDraft = parseEmailDraftJson(raw);
    if (parsedDraft) {
      const candidate = {
        to,
        subject: deriveEmailSubject(request, parsedDraft.subject),
        body: normalizeEmailBody(request, parsedDraft.body, profileName),
      };
      if (!hasEmailFaithfulnessViolation(request, candidate)) return candidate;
      validationError = "The draft added or omitted a date, duration, number, placeholder, or unsupported claim.";
    } else {
      validationError = "The previous response was not a valid JSON object with the required string fields.";
    }
    previousInvalidResponse = raw;
  }
  if (signOffOnlyFailure) {
    throw new Error("email_body_signoff_only");
  }
  return {
    to,
    subject: deriveEmailSubject(request),
    body: buildFallbackEmailBody(request, profileName),
  };
}

const nonNameWords = new Set([
  "a", "an", "and", "at", "address", "com", "dot", "email", "gmail", "hello",
  "hotmail", "icloud", "is", "ko", "mail", "outlook", "par", "pe", "please",
  "rate", "the", "yahoo", "یہ", "اس", "ای", "ایمیل", "میل", "پر", "پتہ",
]);

function isLikelyRecipientName(value: string): boolean {
  return !nonNameWords.has(value.toLowerCase());
}

export function normalizeEmailBody(request: string, draftBody: string, displayName = ""): string {
  const recipientName = extractRecipientName(request);
  const greeting = recipientName ? `Dear ${recipientName},` : "Hello,";
  const lines = draftBody
    .replace(/\r/g, "")
    .split("\n")
    .filter((line) => !/\[[^\]]*]/.test(line))
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);
  const closingIndex = lines.findIndex((line) =>
    /^(?:best\s+regards|kind\s+regards|regards|warm\s+regards|sincerely|yours\s+truly|best|thanks|thank\s+you)\b/i.test(line),
  );
  const content = (closingIndex >= 0 ? lines.slice(0, closingIndex) : lines)
    .join("\n")
    .replace(/^(?:hello|hi|dear(?:\s+[^,\n]+)?|good\s+(?:morning|afternoon|evening))[,!:. ]*/i, "")
    .replace(/(?:\s*,?\s*(?:best\s+regards|kind\s+regards|regards|warm\s+regards|sincerely|yours\s+truly|best|thanks|thank\s+you)[,!:. ]*)+\s*$/i, "")
    .replace(/[ \t]+([,.!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/(?:^|\n)\s*(?:[,;:.!?-]\s*)+/g, "\n")
    .trim();
  const isGenericHello = /\b(?:hello|hi)\b/i.test(request) &&
    !/\b(?:about|regarding|confirm|ask|invite|thank|thanks|apolog|meeting|interview|update|follow up|remind)\b/i.test(request);
  const usableContent = !isGenericHello && content.replace(/[\s.,!?;:()-]/g, "").length >= 8
    ? content
    : fallbackRequestBody(request);
  const safeDisplayName = displayName.replace(/[\r\n[\]]/g, "").trim();
  return `${greeting}\n\n${usableContent}\n\nBest regards,${safeDisplayName ? `\n${safeDisplayName}` : ""}`;
}

const EMAIL_DETAIL_PATTERNS = [
  /\b(?:(?:next|this|last)\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi,
  /\b(?:today|tomorrow|yesterday)\b/gi,
  /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+\d{4})?\b/gi,
  /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:of\s+)?(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/gi,
  /\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b/gi,
  /\b\d{1,2}(?:st|nd|rd|th)\b/gi,
  /\b(?:19|20)\d{2}\b/g,
  /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s+(?:calendar\s+)?(?:days?|weeks?|months?|years?|hours?|nights?)\b/gi,
];

function extractEmailDetails(text: string): string[] {
  const details = EMAIL_DETAIL_PATTERNS.flatMap((pattern) =>
    [...text.matchAll(pattern)].map((match) => match[0].trim()),
  );
  return [...new Set(details)];
}

function normalizeDetailText(text: string): string {
  const numberWords: Record<string, string> = {
    one: "1", two: "2", three: "3", four: "4", five: "5", six: "6",
    seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12",
  };
  return text.toLowerCase()
    .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/g, (word) => numberWords[word] ?? word)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

export function hasEmailFaithfulnessViolation(
  request: string,
  draft: Pick<ParsedEmailDraft, "subject" | "body">,
): boolean {
  const content = `${draft.subject}\n${draft.body}`;
  if (/\[[^\]]+\]|\b(?:insert\s+(?:name|date|details)|recipient(?:'s)?\s+name|your\s+name)\b/i.test(content)) {
    return true;
  }
  if (/\b(?:i\s+(?:have|will)\s+(?:ensure|ensured|promise|guarantee)|because\s+of|due\s+to)\b/i.test(content) &&
      !normalizeDetailText(request).includes(normalizeDetailText(content.match(/\b(?:i\s+(?:have|will)\s+(?:ensure|ensured|promise|guarantee)|because\s+of|due\s+to)[^.!\n]*/i)?.[0] ?? ""))) {
    return true;
  }
  const requestText = normalizeDetailText(request);
  const draftText = normalizeDetailText(content);
  const requestedDetails = extractEmailDetails(request);
  const generatedDetails = extractEmailDetails(content);
  return generatedDetails.some((detail) => !requestText.includes(normalizeDetailText(detail))) ||
    requestedDetails.some((detail) => !draftText.includes(normalizeDetailText(detail)));
}

function fallbackRequestBody(request: string): string {
  const topic = extractEmailTopic(request).replace(/[,.!?;:]+$/g, "").trim();
  const detailFacts = extractEmailDetails(request).filter((detail) =>
    !normalizeDetailText(topic).includes(normalizeDetailText(detail)),
  );
  const detailPhrase = detailFacts.length ? ` for ${detailFacts.join(" and ")}` : "";
  const requestPhrase = topic
    ? normalizeDetailText(topic) === "leave"
      ? `to request leave${detailPhrase}`
      : `regarding ${topic}${detailPhrase}`
    : `to ask about this request${detailPhrase}`;
  return `I am writing ${requestPhrase}. Please let me know if you need any additional details.`;
}
