import type { GuideProgressRecord } from "./contracts";

export type GuideIconName = "mic" | "mail" | "calendar" | "sparkles" | "shield";
export type GuideTone = "tutorial-lavender" | "tutorial-peach" | "tutorial-mint" | "tutorial-amber" | "tutorial-slate";

export type GuideAutoRuleId =
  | "history_exists"
  | "contact_added"
  | "google_connected"
  | "meeting_exists"
  | "meeting_summary_generated"
  | "share_menu_used"
  | "display_name_changed";

export interface GuideTryItAction {
  label: string;
  route: string;
  highlightTarget: string;
  toastHint: string;
  tab?: string;
}

export interface GuideStepDefinition {
  id: string;
  title: string;
  description: string;
  autoRule?: GuideAutoRuleId;
  tryIt?: GuideTryItAction;
}

export interface GuideDefinition {
  id: string;
  estimatedMinutes: number;
  timeLabel: string;
  title: string;
  summary: string;
  icon: GuideIconName;
  tone: GuideTone;
  steps: GuideStepDefinition[];
}

export interface GuideAutoProgressSignals {
  hasHistoryEntry: boolean;
  hasContact: boolean;
  isGoogleConnected: boolean;
  hasMeeting: boolean;
  hasMeetingSummary: boolean;
  shareMenuUsed: boolean;
  displayNameChanged: boolean;
}

export const GUIDES: readonly GuideDefinition[] = [
  {
    id: "first-voice-note",
    estimatedMinutes: 2,
    timeLabel: "2 MIN",
    title: "Find your first voice note",
    summary: "Hold Ctrl+Shift to dictate, let results insert at your cursor, and copy past work from History.",
    icon: "mic",
    tone: "tutorial-lavender",
    steps: [
      {
        id: "hold-to-talk",
        title: "Use Ctrl+Shift hold-to-talk dictation",
        description: "Hold Ctrl+Shift while speaking, then release to send audio to Groq for transcription and formatting.",
        autoRule: "history_exists",
        tryIt: {
          label: "Try it",
          route: "/",
          highlightTarget: "voice-studio",
          toastHint: "Voice Studio is ready — hold your shortcut or click Start capture when you want to dictate.",
        },
      },
      {
        id: "auto-insert-cursor",
        title: "Check automatic cursor insertion",
        description: "Shortcut results insert at your focused cursor automatically when enabled, or stay ready to copy.",
        tryIt: {
          label: "Try it",
          route: "/settings",
          tab: "general",
          highlightTarget: "auto-insert",
          toastHint: "You can turn automatic cursor insertion on or off here.",
        },
      },
      {
        id: "copy-from-history",
        title: "Copy results anytime from History",
        description: "Open History to inspect both the original transcript and processed output, or copy an entry in one click.",
        tryIt: {
          label: "Try it",
          route: "/history",
          highlightTarget: "history-list",
          toastHint: "Past dictations and assistant results appear here with one-click Copy.",
        },
      },
    ],
  },
  {
    id: "write-emails-by-voice",
    estimatedMinutes: 3,
    timeLabel: "3 MIN",
    title: "Write emails by voice",
    summary: "Speak an email command, resolve saved contacts locally, and save verified Gmail drafts.",
    icon: "mail",
    tone: "tutorial-amber",
    steps: [
      {
        id: "speak-email-command",
        title: "Dictate an email command",
        description: "Use your voice shortcut to specify who you are writing to and what the message should say.",
        tryIt: {
          label: "Try it",
          route: "/",
          highlightTarget: "voice-studio",
          toastHint: "Try saying an email request such as who to write to and your topic.",
        },
      },
      {
        id: "saved-contacts",
        title: "Match saved contacts locally",
        description: "Add recipients and spoken aliases in Personalization. Contact matching runs on this device only.",
        autoRule: "contact_added",
        tryIt: {
          label: "Try it",
          route: "/personalization",
          tab: "contacts",
          highlightTarget: "contacts-form",
          toastHint: "Add a contact name, email address, and spoken aliases here.",
        },
      },
      {
        id: "auto-gmail-draft",
        title: "Save automatic Gmail drafts (never sent)",
        description: "Connect Google in Settings and approve draft creation so dictated emails are saved only as drafts in Gmail.",
        autoRule: "google_connected",
        tryIt: {
          label: "Try it",
          route: "/settings",
          tab: "account",
          highlightTarget: "google-account",
          toastHint: "Connect your Google account here to save dictated emails as drafts.",
        },
      },
      {
        id: "check-address",
        title: "Verify the To field before opening Gmail",
        description: "When an address is unclear, Voxly leaves the To field blank with a Check address prompt you can edit directly.",
        tryIt: {
          label: "Try it",
          route: "/settings",
          tab: "general",
          highlightTarget: "auto-gmail-draft",
          toastHint: "Toggle automatic Gmail drafts here anytime.",
        },
      },
    ],
  },
  {
    id: "turn-meeting-into-recap",
    estimatedMinutes: 4,
    timeLabel: "4 MIN",
    title: "Turn a meeting into a recap",
    summary: "Record manually or from call prompts, read English summaries and transcripts, and share recaps.",
    icon: "calendar",
    tone: "tutorial-peach",
    steps: [
      {
        id: "start-or-detect-meeting",
        title: "Start a recording or answer a call prompt",
        description: "Click Start recording on Meetings, or click Record on a Possible meeting detected prompt—Voxly only records after you click.",
        autoRule: "meeting_exists",
        tryIt: {
          label: "Try it",
          route: "/meetings",
          highlightTarget: "meeting-start",
          toastHint: "Use Start recording when you are ready to capture a meeting.",
        },
      },
      {
        id: "english-summary",
        title: "Review the English meeting summary",
        description: "Voxly generates a structured English TL;DR, key discussion points, decisions, and action items.",
        autoRule: "meeting_summary_generated",
        tryIt: {
          label: "Try it",
          route: "/meetings",
          tab: "summary",
          highlightTarget: "meeting-summary",
          toastHint: "Open a meeting to review its Summary tab.",
        },
      },
      {
        id: "transcript-and-notes",
        title: "Check Transcript and Notes tabs",
        description: "Read the original transcript in the spoken language alongside your own device-saved notes.",
        tryIt: {
          label: "Try it",
          route: "/meetings",
          tab: "transcript",
          highlightTarget: "meeting-transcript",
          toastHint: "Switch between Summary, Transcript, and Notes inside a meeting.",
        },
      },
      {
        id: "use-share-menu",
        title: "Export with the Share menu",
        description: "Use Share on any summarized meeting to copy text, download a .txt recap, or draft a Gmail message.",
        autoRule: "share_menu_used",
        tryIt: {
          label: "Try it",
          route: "/meetings",
          highlightTarget: "meeting-share",
          toastHint: "Open Share on a completed meeting to copy, download, or draft.",
        },
      },
    ],
  },
  {
    id: "make-voxly-sound-like-you",
    estimatedMinutes: 3,
    timeLabel: "3 MIN",
    title: "Make Voxly sound like you",
    summary: "Set your display name, writing styles, personal dictionary, contacts, and Speech language.",
    icon: "sparkles",
    tone: "tutorial-mint",
    steps: [
      {
        id: "display-name",
        title: "Update your profile display name",
        description: "Set your display name in Account & plan; Voxly uses it in your workspace and email sign-offs.",
        autoRule: "display_name_changed",
        tryIt: {
          label: "Try it",
          route: "/settings",
          tab: "account",
          highlightTarget: "profile-name",
          toastHint: "Edit your Display name in Account & plan.",
        },
      },
      {
        id: "writing-style-dictionary",
        title: "Configure writing styles and dictionary",
        description: "Add custom instructions, preferred tone chips, and domain words in Personalization.",
        tryIt: {
          label: "Try it",
          route: "/personalization",
          tab: "styles",
          highlightTarget: "personalization-panel",
          toastHint: "Add writing styles or open Dictionary in Personalization.",
        },
      },
      {
        id: "personal-contacts",
        title: "Save contacts in Personalization",
        description: "Keep recipient emails and spoken aliases locally so dictated emails match names accurately.",
        autoRule: "contact_added",
        tryIt: {
          label: "Try it",
          route: "/personalization",
          tab: "contacts",
          highlightTarget: "contacts-form",
          toastHint: "Add contacts and spoken aliases here.",
        },
      },
      {
        id: "speech-language",
        title: "Choose your Speech language",
        description: "Select Auto (English + Urdu), English, Roman Urdu + English, or Urdu in General settings.",
        tryIt: {
          label: "Try it",
          route: "/settings",
          tab: "general",
          highlightTarget: "speech-language",
          toastHint: "Choose English, Roman Urdu + English, or Urdu here.",
        },
      },
    ],
  },
  {
    id: "privacy-and-shortcuts",
    estimatedMinutes: 2,
    timeLabel: "2 MIN",
    title: "Privacy and shortcuts",
    summary: "Review what goes to Groq and Google, what stays local, and how to customize shortcuts.",
    icon: "shield",
    tone: "tutorial-slate",
    steps: [
      {
        id: "data-to-groq-google",
        title: "Know when data goes to Groq or Google",
        description: "Audio goes to Groq only when you capture speech, and drafts or reads go to Google only with your approval and connected scopes.",
        tryIt: {
          label: "Try it",
          route: "/settings",
          tab: "permissions",
          highlightTarget: "permissions-panel",
          toastHint: "Review microphone and speech preview permissions here.",
        },
      },
      {
        id: "local-storage",
        title: "See what stays on this device",
        description: "History, meetings, notes, contacts, and preferences live locally per account in voxly.db; Google OAuth tokens stay encrypted in the main process.",
        tryIt: {
          label: "Try it",
          route: "/history",
          highlightTarget: "history-list",
          toastHint: "Your saved history stays on this device per account.",
        },
      },
      {
        id: "shortcut-keys",
        title: "Customize shortcut keys",
        description: "Adjust your global voice shortcut, hold or toggle mode, and optional rewrite shortcut in General settings.",
        tryIt: {
          label: "Try it",
          route: "/settings",
          tab: "general",
          highlightTarget: "shortcut-keys",
          toastHint: "Customize your global shortcut binding and mode here.",
        },
      },
      {
        id: "disconnect-google",
        title: "Disconnect Google anytime",
        description: "Remove Google integration tokens locally at any time from Account & plan in Settings.",
        tryIt: {
          label: "Try it",
          route: "/settings",
          tab: "account",
          highlightTarget: "google-account",
          toastHint: "Use Disconnect in the Google Account card whenever you want.",
        },
      },
    ],
  },
  {
    id: "voice-coding-prompts",
    estimatedMinutes: 1,
    timeLabel: "1 MIN",
    title: "Create coding prompts by voice",
    summary: "Speak a prompt request and copy or insert the English result where you are working.",
    icon: "mic",
    tone: "tutorial-slate",
    steps: [
      {
        id: "speak-prompt-request",
        title: "Ask Voxly to write a prompt",
        description: "Hold your Voxly shortcut and say a request such as “write me a prompt to make the copy button smaller.”",
      },
      {
        id: "copy-or-paste-prompt",
        title: "Copy or paste the result",
        description: "Use Copy to keep the prompt on your clipboard, or Paste here to insert it at the cursor in the app you were using.",
      },
      {
        id: "automatic-prompt-insertion",
        title: "Choose automatic insertion",
        description: "In Settings, enable Automatically insert voice prompts to insert each prompt at your previous cursor automatically.",
        tryIt: {
          label: "Try it",
          route: "/settings",
          tab: "general",
          highlightTarget: "prompt-auto-insert",
          toastHint: "Turn automatic voice prompt insertion on or off here.",
        },
      },
    ],
  },
] as const;

export function getGuideById(guideId?: string | null): GuideDefinition | undefined {
  return GUIDES.find((guide) => guide.id === guideId);
}

export function isValidGuideStep(guideId: string, stepId: string): boolean {
  const guide = getGuideById(guideId);
  return Boolean(guide?.steps.some((step) => step.id === stepId));
}

export function getCompletedStepSet(
  guideId: string,
  records: readonly GuideProgressRecord[],
): Set<string> {
  return new Set(
    records
      .filter((record) => record.guideId === guideId)
      .map((record) => record.stepId),
  );
}

export function getGuideProgressSummary(
  guide: GuideDefinition,
  records: readonly GuideProgressRecord[],
): { completedCount: number; totalCount: number; isCompleted: boolean } {
  const completedSteps = getCompletedStepSet(guide.id, records);
  const completedCount = guide.steps.filter((step) => completedSteps.has(step.id)).length;
  const totalCount = guide.steps.length;
  return {
    completedCount,
    totalCount,
    isCompleted: totalCount > 0 && completedCount === totalCount,
  };
}

export function getOverallGuidesProgress(records: readonly GuideProgressRecord[]): {
  completedGuides: number;
  totalGuides: number;
} {
  let completedGuides = 0;
  for (const guide of GUIDES) {
    if (getGuideProgressSummary(guide, records).isCompleted) {
      completedGuides += 1;
    }
  }
  return { completedGuides, totalGuides: GUIDES.length };
}

export function getNextIncompleteGuide(records: readonly GuideProgressRecord[]): GuideDefinition {
  return (
    GUIDES.find((guide) => !getGuideProgressSummary(guide, records).isCompleted) ?? GUIDES[0]
  );
}

export function isAutoRuleSatisfied(
  rule: GuideAutoRuleId,
  signals: GuideAutoProgressSignals,
): boolean {
  switch (rule) {
    case "history_exists":
      return signals.hasHistoryEntry;
    case "contact_added":
      return signals.hasContact;
    case "google_connected":
      return signals.isGoogleConnected;
    case "meeting_exists":
      return signals.hasMeeting;
    case "meeting_summary_generated":
      return signals.hasMeetingSummary;
    case "share_menu_used":
      return signals.shareMenuUsed;
    case "display_name_changed":
      return signals.displayNameChanged;
  }
}

export function computeAutoCompletedSteps(
  signals: GuideAutoProgressSignals,
  existingRecords: readonly GuideProgressRecord[],
): Array<{ guideId: string; stepId: string; title: string }> {
  const completedKeys = new Set(existingRecords.map((item) => `${item.guideId}:${item.stepId}`));
  const newlyCompleted: Array<{ guideId: string; stepId: string; title: string }> = [];
  for (const guide of GUIDES) {
    for (const step of guide.steps) {
      if (!step.autoRule) continue;
      const key = `${guide.id}:${step.id}`;
      if (completedKeys.has(key)) continue;
      if (isAutoRuleSatisfied(step.autoRule, signals)) {
        newlyCompleted.push({ guideId: guide.id, stepId: step.id, title: step.title });
      }
    }
  }
  return newlyCompleted;
}

