import type {
  GmailDraftCreationResult,
  GmailDraftResult,
  GmailEmailDraft,
} from "../shared/contracts";

export async function createGmailDraftAfterConfirmation(
  email: GmailEmailDraft,
  confirm: (email: GmailEmailDraft) => Promise<boolean>,
  create: (email: GmailEmailDraft) => Promise<GmailDraftResult>,
): Promise<GmailDraftCreationResult> {
  if (!(await confirm(email))) return { email, draftId: null, cancelled: true };
  const draft = await create(email);
  return { email, draftId: draft.id, cancelled: false };
}
