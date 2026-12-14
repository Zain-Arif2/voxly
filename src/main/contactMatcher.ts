import type { Contact, GmailEmailDraft } from "../shared/contracts";
import {
  extractRecipientName,
  hasUnclearRecipientAddress,
} from "../shared/emailDraft.ts";

function normalizeContactName(value: string): string {
  return value.normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function editDistance(left: string, right: string): number {
  const previous = Array.from({ length: right.length + 1 }, (_value, index) => index);
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    let diagonal = previous[0];
    previous[0] = leftIndex;
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const above = previous[rightIndex];
      previous[rightIndex] = Math.min(
        previous[rightIndex] + 1,
        previous[rightIndex - 1] + 1,
        diagonal + (left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1),
      );
      diagonal = above;
    }
  }
  return previous[right.length];
}

function namesMatch(spoken: string, stored: string): boolean {
  const query = normalizeContactName(spoken);
  const candidate = normalizeContactName(stored);
  if (!query || !candidate) return false;
  if (query === candidate) return true;
  const queryTokens = query.split(" ");
  const candidateTokens = candidate.split(" ");
  if (queryTokens.length === 1 && candidateTokens.some((token) => token === query)) return true;
  const limit = query.length >= 7 ? 2 : 1;
  return Math.min(...candidateTokens.map((token) =>
    token.length >= 3 && Math.abs(token.length - query.length) <= limit
      ? editDistance(query, token)
      : Number.POSITIVE_INFINITY,
  )) <= limit;
}

export function resolveContactMatches(spokenName: string, contacts: Contact[]): Contact[] {
  const matches = contacts.filter((contact) =>
    [contact.displayName, ...contact.aliases].some((name) => namesMatch(spokenName, name)),
  );
  const unique = new Map(matches.map((contact) => [contact.email.toLowerCase(), contact]));
  return [...unique.values()];
}

function unclearAddressFragment(request: string): string {
  const fragment = request.match(/[\p{L}\p{N}._%+-]+\s+(?:at(?:\s+(?:the\s+)?rate(?:\s+of)?)?|@)\s*[^,;!?]*/iu)?.[0];
  return fragment?.trim().slice(0, 120) ?? request.trim().slice(0, 120);
}

export function resolveEmailDraftRecipient(
  draft: GmailEmailDraft,
  request: string,
  contacts: Contact[],
): GmailEmailDraft {
  if (draft.to.trim()) return draft;
  const name = extractRecipientName(request);
  if (name) {
    const matches = resolveContactMatches(name, contacts);
    if (matches.length === 1) return { ...draft, to: matches[0].email };
    if (matches.length > 1) {
      return {
        ...draft,
        recipientCandidates: matches,
        recipientNote: "Several contacts match. Choose one for this email.",
      };
    }
    return {
      ...draft,
      recipientNote: "Address not recognized, please type it or add a contact",
    };
  }
  if (hasUnclearRecipientAddress(request)) {
    return {
      ...draft,
      heardAddress: unclearAddressFragment(request),
      recipientNote: "Address not recognized, please type it or add a contact",
    };
  }
  return draft;
}
