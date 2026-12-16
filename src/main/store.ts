import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, copyFile, mkdir, readFile, rename, unlink } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import {
  DEFAULT_MEETING_DETECTION_APPS,
  MEETING_DETECTION_APPS,
} from "../shared/contracts.ts";
import { getGuideById, isValidGuideStep } from "../shared/guides.ts";
import { normalizeVoiceShortcutPreset } from "../shared/voiceShortcuts.ts";
import type {
  AssistantIntent,
  Conversation,
  ConversationMessage,
  AccountWorkspaceIdentity,
  Contact,
  GoogleCalendarEvent,
  GuideProgressRecord,
  HistoryEntry,
  HistoryFilter,
  Meeting,
  MeetingAppId,
  PersistedSnapshot,
  WorkspaceState,
  Preferences,
  SpeechLanguage,
  ThemeMode,
} from "../shared/contracts.ts";

export interface StoredMcpServer {
  id: string;
  name: string;
  command: string;
  args: string[];
  environmentKeys: string[];
  encryptedEnvironment: string | null;
}

export interface SavedWindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

function isSavedWindowBounds(value: unknown): value is SavedWindowBounds {
  return isRecord(value) &&
    typeof value.x === "number" &&
    Number.isFinite(value.x) &&
    typeof value.y === "number" &&
    Number.isFinite(value.y) &&
    typeof value.width === "number" &&
    Number.isFinite(value.width) &&
    value.width > 0 &&
    typeof value.height === "number" &&
    Number.isFinite(value.height) &&
    value.height > 0;
}

interface LegacyStoreDocument {
  version: 1 | 2;
  workspace: WorkspaceState | null;
  history: HistoryEntry[];
  mcpServers: StoredMcpServer[];
}

type DatabaseRow = Record<string, string | number | bigint | Uint8Array | null>;

const SAMPLE_RECORD_IDS = {
  meetings: new Set(["meet-1", "meet-2", "meet-3"]),
  conversations: new Set(["conversation-1"]),
};
const ACTIVE_ACCOUNT_METADATA_KEY = "active_workspace_account";
const ACCOUNT_SNAPSHOT_PREFIX = "account_snapshot:";
const LEGACY_UNASSIGNED_ACCOUNT = `${ACCOUNT_SNAPSHOT_PREFIX}legacy-unassigned`;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS store_metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS profile_and_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    authenticated INTEGER NOT NULL,
    authentication_provider TEXT,
    profile_name TEXT NOT NULL,
    profile_email TEXT NOT NULL,
    profile_role TEXT NOT NULL,
    onboarding_complete INTEGER NOT NULL,
    launch_at_login INTEGER NOT NULL,
    close_to_tray INTEGER NOT NULL,
    theme_mode TEXT NOT NULL DEFAULT 'light',
    speech_language TEXT NOT NULL DEFAULT 'roman-urdu-english',
    notch_enabled INTEGER NOT NULL DEFAULT 1,
    notch_glow_enabled INTEGER NOT NULL DEFAULT 1,
    notch_sound_enabled INTEGER NOT NULL DEFAULT 0,
    notch_sound_volume INTEGER NOT NULL DEFAULT 35,
    dictation_cues_enabled INTEGER NOT NULL DEFAULT 1,
    meeting_cues_enabled INTEGER NOT NULL DEFAULT 1,
    popup_sounds_enabled INTEGER NOT NULL DEFAULT 1,
    hold_to_talk_enabled INTEGER NOT NULL,
    shortcut_mode TEXT NOT NULL CHECK (shortcut_mode IN ('hold', 'toggle')),
    shortcut_accelerator TEXT NOT NULL,
    app_aware_tone_enabled INTEGER NOT NULL DEFAULT 1,
    rewrite_shortcut_accelerator TEXT NOT NULL DEFAULT '',
    rewrite_selection_consent_granted INTEGER NOT NULL DEFAULT 0,
    web_speech_preview_enabled INTEGER NOT NULL DEFAULT 0,
    web_speech_preview_consent_granted INTEGER NOT NULL DEFAULT 0,
    insert_results_automatically INTEGER NOT NULL DEFAULT 1,
    prompt_results_auto_insert INTEGER NOT NULL DEFAULT 0,
    auto_create_gmail_draft INTEGER NOT NULL DEFAULT 0,
    gmail_auto_draft_consent_granted INTEGER NOT NULL DEFAULT 0,
    gmail_auto_draft_consent_declined INTEGER NOT NULL DEFAULT 0,
    meeting_recording_consent_granted INTEGER NOT NULL DEFAULT 0,
    calendar_connect_banner_dismissed INTEGER NOT NULL DEFAULT 0,
    microphone_permission INTEGER NOT NULL,
    notifications INTEGER NOT NULL,
    meeting_detection_enabled INTEGER NOT NULL DEFAULT 0,
    meeting_detection_watched_apps_json TEXT NOT NULL DEFAULT '["zoom","teams","webex","slack","discord","chrome","edge","brave","firefox"]',
    meeting_reminders_enabled INTEGER NOT NULL DEFAULT 1,
    meeting_reminder_lead_minutes INTEGER NOT NULL DEFAULT 5,
    show_meeting_summary_ready_card INTEGER NOT NULL DEFAULT 1,
    writing_styles_json TEXT NOT NULL,
    integration_google_calendar INTEGER NOT NULL,
    integration_slack INTEGER NOT NULL,
    integration_gmail INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS history_entries (
    id TEXT PRIMARY KEY,
    mode TEXT NOT NULL CHECK (mode IN ('dictation', 'assistant', 'prompt', 'meeting')),
    title TEXT NOT NULL,
    raw_transcript TEXT NOT NULL,
    output_text TEXT NOT NULL,
    target_app TEXT,
    result_kind TEXT,
    word_count INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL,
    meeting_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_history_created_at ON history_entries(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_history_mode_created ON history_entries(mode, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_history_meeting_id ON history_entries(meeting_id);

  CREATE TABLE IF NOT EXISTS meetings (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('upcoming', 'live', 'completed')),
    transcript TEXT,
    tldr TEXT,
    key_points_json TEXT NOT NULL,
    action_items_json TEXT NOT NULL,
    summary_title TEXT,
    duration_ms INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    starts_at TEXT NOT NULL,
    duration_minutes INTEGER NOT NULL,
    attendees_json TEXT NOT NULL,
    platform TEXT NOT NULL,
    join_url TEXT,
    notes TEXT NOT NULL,
    summary_status TEXT NOT NULL DEFAULT 'ready'
      CHECK (summary_status IN ('ready', 'processing', 'failed')),
    source_app TEXT,
    decisions_json TEXT NOT NULL DEFAULT '[]',
    open_questions_json TEXT NOT NULL DEFAULT '[]',
    transcript_quality_note TEXT
    , transcript_turns_json TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX IF NOT EXISTS idx_meetings_status_start ON meetings(status, starts_at);

  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    created_at TEXT NOT NULL,
    position INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_messages_conversation_position ON messages(conversation_id, position);

  CREATE TABLE IF NOT EXISTS personalization_rules (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('snippet', 'dictionary_entry', 'custom_instructions')),
    label TEXT NOT NULL,
    content TEXT NOT NULL,
    position INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_personalization_kind_position ON personalization_rules(kind, position);

  CREATE TABLE IF NOT EXISTS contacts (
    id TEXT NOT NULL,
    account_key TEXT NOT NULL,
    display_name TEXT NOT NULL,
    email TEXT NOT NULL,
    aliases_json TEXT NOT NULL DEFAULT '[]',
    PRIMARY KEY (account_key, id),
    UNIQUE (account_key, email)
  );
  CREATE INDEX IF NOT EXISTS idx_contacts_account_name ON contacts(account_key, display_name);

  CREATE TABLE IF NOT EXISTS mcp_servers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    command TEXT NOT NULL,
    args_json TEXT NOT NULL,
    environment_keys_json TEXT NOT NULL,
    encrypted_environment TEXT
  );

  CREATE TABLE IF NOT EXISTS auth_sessions (
    id TEXT PRIMARY KEY CHECK (id = 'google'),
    encrypted_payload TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS guide_progress (
    account_id TEXT NOT NULL,
    guide_id TEXT NOT NULL,
    step_id TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    PRIMARY KEY (account_id, guide_id, step_id)
  );
  CREATE INDEX IF NOT EXISTS idx_guide_progress_account ON guide_progress(account_id);

  CREATE TABLE IF NOT EXISTS calendar_event_cache (
    account_id TEXT NOT NULL PRIMARY KEY,
    events_json TEXT NOT NULL,
    last_synced_at TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS fired_meeting_reminders (
    account_id TEXT NOT NULL,
    reminder_key TEXT NOT NULL,
    fired_at TEXT NOT NULL,
    PRIMARY KEY (account_id, reminder_key)
  );
  CREATE INDEX IF NOT EXISTS idx_fired_reminders_account ON fired_meeting_reminders(account_id);
`;

export class LocalSqliteStore {
  readonly databasePath: string;
  private readonly legacyJsonPath: string;
  private database: DatabaseSync | null = null;
  private initialization: Promise<void> | null = null;
  private initialized = false;

  constructor(userDataPath: string) {
    this.databasePath = join(userDataPath, "voxly.db");
    this.legacyJsonPath = join(userDataPath, "voxly-data.json");
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    if (this.initialization) return this.initialization;

    this.initialization = this.openDatabase();
    try {
      await this.initialization;
      this.initialized = true;
    } catch (error) {
      this.database?.close();
      this.database = null;
      this.initialization = null;
      throw error;
    }
  }

  async getSnapshot(): Promise<PersistedSnapshot> {
    await this.initialize();
    return this.readSnapshotFromDatabase();
  }

  async switchAccount(
    identity: AccountWorkspaceIdentity | null,
    expectedIdentity?: AccountWorkspaceIdentity | null,
  ): Promise<PersistedSnapshot> {
    await this.initialize();
    const targetKey = identity ? accountWorkspaceKey(identity) : null;
    let activeSnapshot: PersistedSnapshot | null = null;
    this.transaction(() => {
      const database = this.getDatabase();
      const currentSnapshot = this.readSnapshotFromDatabase();
      const activeRecord = database.prepare(
        "SELECT value FROM store_metadata WHERE key = ?",
      ).get(ACTIVE_ACCOUNT_METADATA_KEY);
      const hasActiveMarker = activeRecord !== undefined;
      const activeKey = activeRecord
        ? requiredString(activeRecord, "value") || null
        : null;
      if (hasActiveMarker && expectedIdentity !== undefined) {
        const expectedKey = expectedIdentity ? accountWorkspaceKey(expectedIdentity) : null;
        if (expectedKey !== activeKey) {
          throw new Error("The active account changed. Reload the workspace before switching accounts.");
        }
      }

      if (!hasActiveMarker) {
        if (hasWorkspaceData(currentSnapshot)) {
          this.writeMetadata(LEGACY_UNASSIGNED_ACCOUNT, JSON.stringify(currentSnapshot));
        }
      } else if (activeKey) {
        this.writeAccountSnapshot(activeKey, currentSnapshot);
      }

      if (!hasActiveMarker || activeKey !== targetKey) {
        const nextSnapshot = targetKey ? this.readAccountSnapshot(targetKey) : null;
        this.restoreAccountSnapshot(nextSnapshot);
      }
      this.writeMetadata(ACTIVE_ACCOUNT_METADATA_KEY, targetKey ?? "");
      activeSnapshot = this.readSnapshotFromDatabase();
    });
    if (!activeSnapshot) throw new Error("The switched account workspace could not be loaded.");
    return activeSnapshot;
  }

  getActiveAccountKey(): string | null {
    if (!this.initialized) throw new Error("The local data store is not initialized.");
    const row = this.getDatabase().prepare(
      "SELECT value FROM store_metadata WHERE key = ?",
    ).get(ACTIVE_ACCOUNT_METADATA_KEY);
    return row ? requiredString(row, "value") || null : null;
  }

  getActiveAccountEmail(): string | null {
    if (!this.initialized) throw new Error("The local data store is not initialized.");
    const row = this.getDatabase().prepare(
      "SELECT profile_email FROM profile_and_settings WHERE id = 1",
    ).get();
    if (!row) return null;
    return requiredString(row, "profile_email").trim() || null;
  }

  getActiveProfileName(): string {
    if (!this.initialized) throw new Error("The local data store is not initialized.");
    const row = this.getDatabase().prepare(
      "SELECT profile_name FROM profile_and_settings WHERE id = 1",
    ).get();
    return row ? requiredString(row, "profile_name").trim() : "";
  }

  async getContacts(expectedAccountKey?: string | null): Promise<Contact[]> {
    await this.initialize();
    const accountKey = expectedAccountKey === undefined
      ? this.getActiveAccountKey()
      : expectedAccountKey;
    this.assertContactAccount(accountKey);
    return this.getDatabase().prepare(`
      SELECT id, display_name, email, aliases_json
      FROM contacts WHERE account_key = ? ORDER BY display_name COLLATE NOCASE
    `).all(accountKey).map((row) => ({
      id: requiredString(row, "id"),
      displayName: requiredString(row, "display_name"),
      email: requiredString(row, "email"),
      aliases: parseStringArray(row, "aliases_json"),
    }));
  }

  async saveContact(contact: Contact, expectedAccountKey: string | null): Promise<Contact[]> {
    await this.initialize();
    this.assertContactAccount(expectedAccountKey);
    if (!isContact(contact)) throw new Error("The contact is invalid.");
    this.getDatabase().prepare(`
      INSERT INTO contacts (id, account_key, display_name, email, aliases_json)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(account_key, id) DO UPDATE SET
        display_name = excluded.display_name,
        email = excluded.email,
        aliases_json = excluded.aliases_json
    `).run(
      contact.id,
      expectedAccountKey,
      contact.displayName.trim(),
      contact.email.trim().toLowerCase(),
      JSON.stringify(contact.aliases.map((alias) => alias.trim()).filter(Boolean)),
    );
    return this.getContacts(expectedAccountKey);
  }

  async deleteContact(contactId: string, expectedAccountKey: string | null): Promise<Contact[]> {
    await this.initialize();
    this.assertContactAccount(expectedAccountKey);
    if (!contactId.trim()) throw new Error("The contact identifier is invalid.");
    this.getDatabase().prepare(
      "DELETE FROM contacts WHERE account_key = ? AND id = ?",
    ).run(expectedAccountKey, contactId);
    return this.getContacts(expectedAccountKey);
  }

  async getGuideProgress(expectedAccountKey?: string | null): Promise<GuideProgressRecord[]> {
    await this.initialize();
    const accountId = expectedAccountKey === undefined
      ? this.getActiveAccountKey()
      : expectedAccountKey;
    if (!accountId || accountId !== this.getActiveAccountKey()) {
      throw new Error("Guide progress belongs to a different signed-in account.");
    }
    return this.getDatabase().prepare(`
      SELECT guide_id, step_id, completed_at
      FROM guide_progress WHERE account_id = ?
      ORDER BY guide_id, step_id
    `).all(accountId).map((row) => ({
      guideId: requiredString(row, "guide_id"),
      stepId: requiredString(row, "step_id"),
      completedAt: requiredString(row, "completed_at"),
    }));
  }

  async setGuideStepCompleted(
    guideId: string,
    stepId: string,
    completed: boolean,
    expectedAccountKey?: string | null,
  ): Promise<GuideProgressRecord[]> {
    await this.initialize();
    const accountId = expectedAccountKey === undefined
      ? this.getActiveAccountKey()
      : expectedAccountKey;
    if (!accountId || accountId !== this.getActiveAccountKey()) {
      throw new Error("Guide progress belongs to a different signed-in account.");
    }
    if (!isValidGuideStep(guideId, stepId)) {
      throw new Error("The guide step identifier is invalid.");
    }
    if (completed) {
      this.getDatabase().prepare(`
        INSERT INTO guide_progress (account_id, guide_id, step_id, completed_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(account_id, guide_id, step_id) DO NOTHING
      `).run(accountId, guideId, stepId, new Date().toISOString());
    } else {
      this.getDatabase().prepare(`
        DELETE FROM guide_progress
        WHERE account_id = ? AND guide_id = ? AND step_id = ?
      `).run(accountId, guideId, stepId);
    }
    return this.getGuideProgress(accountId);
  }

  async resetGuideProgress(
    guideId: string,
    expectedAccountKey?: string | null,
  ): Promise<GuideProgressRecord[]> {
    await this.initialize();
    const accountId = expectedAccountKey === undefined
      ? this.getActiveAccountKey()
      : expectedAccountKey;
    if (!accountId || accountId !== this.getActiveAccountKey()) {
      throw new Error("Guide progress belongs to a different signed-in account.");
    }
    if (!getGuideById(guideId)) {
      throw new Error("The guide identifier is invalid.");
    }
    this.getDatabase().prepare(`
      DELETE FROM guide_progress
      WHERE account_id = ? AND guide_id = ?
    `).run(accountId, guideId);
    return this.getGuideProgress(accountId);
  }

  async getCalendarCache(
    expectedAccountKey?: string | null,
  ): Promise<{ events: GoogleCalendarEvent[]; lastSyncedAt: string | null }> {
    await this.initialize();
    const accountId = expectedAccountKey === undefined
      ? this.getActiveAccountKey()
      : expectedAccountKey;
    if (!accountId || accountId !== this.getActiveAccountKey()) {
      return { events: [], lastSyncedAt: null };
    }
    const row = this.getDatabase().prepare(`
      SELECT events_json, last_synced_at
      FROM calendar_event_cache WHERE account_id = ?
    `).get(accountId);
    if (!row) return { events: [], lastSyncedAt: null };
    try {
      const parsed: unknown = JSON.parse(requiredString(row, "events_json"));
      const events = Array.isArray(parsed) ? parsed.filter(isGoogleCalendarEvent) : [];
      return {
        events,
        lastSyncedAt: nullableString(row, "last_synced_at"),
      };
    } catch {
      return { events: [], lastSyncedAt: null };
    }
  }

  async saveCalendarCache(
    events: GoogleCalendarEvent[],
    lastSyncedAt: string | null,
    expectedAccountKey?: string | null,
  ): Promise<void> {
    await this.initialize();
    const accountId = expectedAccountKey === undefined
      ? this.getActiveAccountKey()
      : expectedAccountKey;
    if (!accountId || accountId !== this.getActiveAccountKey()) {
      throw new Error("Calendar cache belongs to a different signed-in account.");
    }
    this.getDatabase().prepare(`
      INSERT INTO calendar_event_cache (account_id, events_json, last_synced_at, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(account_id) DO UPDATE SET
        events_json = excluded.events_json,
        last_synced_at = excluded.last_synced_at,
        updated_at = excluded.updated_at
    `).run(accountId, JSON.stringify(events), lastSyncedAt, new Date().toISOString());
  }

  async clearCalendarCache(expectedAccountKey?: string | null): Promise<void> {
    await this.initialize();
    const accountId = expectedAccountKey === undefined
      ? this.getActiveAccountKey()
      : expectedAccountKey;
    if (!accountId || accountId !== this.getActiveAccountKey()) return;
    this.getDatabase().prepare(`
      DELETE FROM calendar_event_cache WHERE account_id = ?
    `).run(accountId);
  }

  async hasFiredMeetingReminder(
    reminderKey: string,
    expectedAccountKey?: string | null,
  ): Promise<boolean> {
    await this.initialize();
    const accountId = expectedAccountKey === undefined
      ? this.getActiveAccountKey()
      : expectedAccountKey;
    if (!accountId || accountId !== this.getActiveAccountKey()) return true;
    const row = this.getDatabase().prepare(`
      SELECT 1 AS found FROM fired_meeting_reminders
      WHERE account_id = ? AND reminder_key = ?
      LIMIT 1
    `).get(accountId, reminderKey);
    return row !== undefined;
  }

  async markMeetingReminderFired(
    reminderKey: string,
    expectedAccountKey?: string | null,
  ): Promise<void> {
    await this.initialize();
    const accountId = expectedAccountKey === undefined
      ? this.getActiveAccountKey()
      : expectedAccountKey;
    if (!accountId || accountId !== this.getActiveAccountKey()) return;
    this.getDatabase().prepare(`
      INSERT INTO fired_meeting_reminders (account_id, reminder_key, fired_at)
      VALUES (?, ?, ?)
      ON CONFLICT(account_id, reminder_key) DO NOTHING
    `).run(accountId, reminderKey, new Date().toISOString());
  }

  async getMainWindowBounds(): Promise<SavedWindowBounds | null> {
    await this.initialize();
    const row = this.getDatabase().prepare(
      "SELECT value FROM store_metadata WHERE key = 'main_window_bounds'",
    ).get();
    if (!row) return null;

    let value: unknown;
    try {
      value = JSON.parse(requiredString(row, "value"));
    } catch (error) {
      throw new Error("Saved main window bounds contain invalid data.", { cause: error });
    }
    if (!isSavedWindowBounds(value)) {
      throw new Error("Saved main window bounds are invalid.");
    }
    return {
      x: value.x,
      y: value.y,
      width: value.width,
      height: value.height,
    };
  }

  saveMainWindowBounds(bounds: SavedWindowBounds): void {
    if (!this.initialized) throw new Error("The local data store is not initialized.");
    this.getDatabase().prepare(`
      INSERT INTO store_metadata (key, value) VALUES ('main_window_bounds', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(JSON.stringify(bounds));
  }

  async saveWorkspace(workspace: WorkspaceState): Promise<void> {
    await this.initialize();
    const activeKey = this.getActiveAccountKey();
    const workspaceKey = accountWorkspaceKeyFromState(workspace);
    if (activeKey && workspaceKey !== activeKey) {
      throw new Error("The workspace belongs to a different signed-in account.");
    }
    if (!activeKey && workspace.authenticated) {
      throw new Error("Sign in to the matching account before saving this workspace.");
    }
    this.transaction(() => this.writeWorkspace(workspace));
  }

  async saveDetectedMeeting(meeting: Meeting, expectedAccountKey: string | null): Promise<void> {
    await this.initialize();
    if (!isMeeting(meeting) || meeting.status !== "completed" || meeting.isRecording) {
      throw new Error("The detected meeting record is invalid.");
    }
    if (!expectedAccountKey || expectedAccountKey !== this.getActiveAccountKey()) {
      throw new Error("The detected meeting belongs to a different signed-in account.");
    }
    this.transaction(() => this.insertMeeting(meeting));
  }

  async saveMeetingProcessing(
    meeting: Meeting,
    expectedAccountKey: string | null,
  ): Promise<void> {
    await this.initialize();
    if (!isMeeting(meeting) || meeting.status !== "processing" || meeting.isRecording) {
      throw new Error("The meeting processing record is invalid.");
    }
    if (!expectedAccountKey || expectedAccountKey !== this.getActiveAccountKey()) {
      throw new Error("The meeting belongs to a different signed-in account.");
    }
    this.transaction(() => this.insertMeeting(meeting));
  }

  async saveMeetingTranscript(
    meetingId: string,
    transcript: string,
    expectedAccountKey: string | null,
    transcriptTurns?: Meeting["transcriptTurns"],
  ): Promise<void> {
    await this.assertMeetingAccount(expectedAccountKey);
    if (!transcript.trim()) return;
    this.getDatabase().prepare(`
      UPDATE meetings SET transcript = ?, transcript_turns_json = ?, updated_at = ?
      WHERE id = ? AND summary_status = 'processing'
    `).run(
      transcript,
      JSON.stringify(transcriptTurns ?? [{ speaker: "You", text: transcript }]),
      new Date().toISOString(),
      meetingId,
    );
  }

  async completeMeeting(
    meetingId: string,
    transcript: string,
    durationSeconds: number,
    summary: Meeting["summary"],
    expectedAccountKey: string | null,
    transcriptTurns?: Meeting["transcriptTurns"],
  ): Promise<void> {
    await this.assertMeetingAccount(expectedAccountKey);
    if (!summary) throw new Error("The completed meeting summary is invalid.");
    this.getDatabase().prepare(`
      UPDATE meetings SET
        title = ?, status = 'completed', summary_status = 'ready',
        transcript = ?, tldr = ?, key_points_json = ?, action_items_json = ?,
        summary_title = ?, decisions_json = ?, open_questions_json = ?,
        transcript_quality_note = ?, transcript_turns_json = ?, duration_ms = ?, duration_minutes = ?,
        updated_at = ?
      WHERE id = ?
    `).run(
      summary.title,
      transcript,
      summary.tldr,
      JSON.stringify(summary.keyPoints),
      JSON.stringify(summary.actionItems),
      summary.title,
      JSON.stringify(summary.decisions),
      JSON.stringify(summary.openQuestions),
      summary.transcriptQualityNote ?? null,
      JSON.stringify(transcriptTurns ?? [{ speaker: "You", text: transcript }]),
      Math.round(durationSeconds * 1000),
      Math.max(1, Math.ceil(durationSeconds / 60)),
      new Date().toISOString(),
      meetingId,
    );
  }

  async failMeeting(meetingId: string, expectedAccountKey: string | null): Promise<void> {
    await this.assertMeetingAccount(expectedAccountKey);
    this.getDatabase().prepare(`
      UPDATE meetings SET summary_status = 'failed', updated_at = ?
      WHERE id = ? AND summary_status = 'processing'
    `).run(new Date().toISOString(), meetingId);
  }

  async getMeeting(meetingId: string, expectedAccountKey: string | null): Promise<Meeting | null> {
    await this.assertMeetingAccount(expectedAccountKey);
    const row = this.getDatabase().prepare("SELECT * FROM meetings WHERE id = ?").get(meetingId);
    return row ? this.readMeeting(row) : null;
  }

  async appendHistory(entry: HistoryEntry, expectedAccountKey?: string | null): Promise<void> {
    await this.initialize();
    const activeKey = this.getActiveAccountKey();
    if (!activeKey) throw new Error("Sign in before saving account history.");
    if (expectedAccountKey !== undefined && expectedAccountKey !== activeKey) {
      throw new Error("The history entry belongs to a different signed-in account.");
    }
    this.transaction(() => this.insertHistoryEntry(entry));
  }

  async appendHistoryForAccount(
    entry: HistoryEntry,
    identity: AccountWorkspaceIdentity,
  ): Promise<void> {
    await this.appendHistory(entry, accountWorkspaceKey(identity));
  }

  async saveShortcutAssistantConversation(
    conversation: Conversation,
    expectedAccountKey: string | null,
  ): Promise<void> {
    await this.initialize();
    const activeKey = this.getActiveAccountKey();
    if (!activeKey || activeKey !== expectedAccountKey) {
      throw new Error("The shortcut conversation belongs to a different signed-in account.");
    }
    if (!isConversation(conversation) || conversation.messages.length !== 2 ||
        conversation.messages[0].role !== "user" ||
        conversation.messages[1].role !== "assistant") {
      throw new Error("The shortcut conversation is invalid.");
    }
    this.transaction(() => {
      const database = this.getDatabase();
      const inserted = database.prepare(
        "INSERT INTO conversations (id, title, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING",
      ).run(conversation.id, conversation.title, conversation.updatedAt);
      if (Number(inserted.changes) === 0) return;
      const insertMessage = database.prepare(`
        INSERT INTO messages (id, conversation_id, role, content, created_at, position)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      conversation.messages.forEach((message, position) => {
        insertMessage.run(
          message.id,
          conversation.id,
          message.role,
          message.content,
          message.createdAt,
          position,
        );
      });
    });
  }

  async clearHistory(filter: HistoryFilter, identity: AccountWorkspaceIdentity | null): Promise<void> {
    await this.initialize();
    const activeKey = this.getActiveAccountKey();
    const expectedKey = identity ? accountWorkspaceKey(identity) : null;
    if (!activeKey || expectedKey !== activeKey) {
      throw new Error("The active account changed. Reload history before clearing it.");
    }
    if (filter === "all") {
      this.getDatabase().prepare("DELETE FROM history_entries").run();
    } else {
      this.getDatabase().prepare("DELETE FROM history_entries WHERE mode = ?").run(filter);
    }
  }

  async getMcpServers(): Promise<StoredMcpServer[]> {
    await this.initialize();
    return this.getDatabase().prepare("SELECT * FROM mcp_servers ORDER BY rowid").all()
      .map((row) => this.readMcpServer(row));
  }

  async saveMcpServer(server: StoredMcpServer): Promise<void> {
    await this.initialize();
    this.getDatabase().prepare(`
      INSERT INTO mcp_servers (
        id, name, command, args_json, environment_keys_json, encrypted_environment
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        command = excluded.command,
        args_json = excluded.args_json,
        environment_keys_json = excluded.environment_keys_json,
        encrypted_environment = excluded.encrypted_environment
    `).run(
      server.id,
      server.name,
      server.command,
      JSON.stringify(server.args),
      JSON.stringify(server.environmentKeys),
      server.encryptedEnvironment,
    );
  }

  async removeMcpServer(id: string): Promise<void> {
    await this.initialize();
    this.getDatabase().prepare("DELETE FROM mcp_servers WHERE id = ?").run(id);
  }

  async getEncryptedAuthSession(): Promise<string | null> {
    await this.initialize();
    const row = this.getDatabase().prepare(
      "SELECT encrypted_payload FROM auth_sessions WHERE id = 'google'",
    ).get();
    return row ? requiredString(row, "encrypted_payload") : null;
  }

  async saveEncryptedAuthSession(encryptedPayload: string): Promise<void> {
    if (!encryptedPayload) throw new Error("The encrypted Google session is empty.");
    await this.initialize();
    this.getDatabase().prepare(`
      INSERT INTO auth_sessions (id, encrypted_payload, updated_at)
      VALUES ('google', ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        encrypted_payload = excluded.encrypted_payload,
        updated_at = excluded.updated_at
    `).run(encryptedPayload, new Date().toISOString());
  }

  async clearAuthSession(): Promise<void> {
    await this.initialize();
    this.getDatabase().prepare("DELETE FROM auth_sessions WHERE id = 'google'").run();
  }

  close(): void {
    this.database?.close();
    this.database = null;
    this.initialized = false;
    this.initialization = null;
  }

  private async openDatabase(): Promise<void> {
    await mkdir(dirname(this.databasePath), { recursive: true });
    this.database = new DatabaseSync(this.databasePath, { timeout: 5000 });
    this.database.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    this.database.exec(SCHEMA);
    const versionRow = this.database.prepare("PRAGMA user_version").get();
    const schemaVersion = versionRow ? requiredNumber(versionRow, "user_version") : 0;
    if (schemaVersion > 20) {
      throw new Error(`The local SQLite database schema version ${schemaVersion} is newer than Voxly supports.`);
    }
    if (schemaVersion < 2) {
      this.transaction(() => {
        this.ensureSettingsColumn(
          "meeting_detection_enabled",
          "INTEGER NOT NULL DEFAULT 0",
        );
        this.ensureSettingsColumn(
          "meeting_detection_watched_apps_json",
          `TEXT NOT NULL DEFAULT '${JSON.stringify(DEFAULT_MEETING_DETECTION_APPS)}'`,
        );
        this.database?.exec("PRAGMA user_version = 2");
      });
    }
    if (schemaVersion < 3) {
      this.transaction(() => {
        this.ensureSettingsColumn("notch_enabled", "INTEGER NOT NULL DEFAULT 1");
        this.ensureSettingsColumn("notch_glow_enabled", "INTEGER NOT NULL DEFAULT 1");
        this.ensureSettingsColumn("notch_sound_enabled", "INTEGER NOT NULL DEFAULT 0");
        this.ensureSettingsColumn("notch_sound_volume", "INTEGER NOT NULL DEFAULT 35");
        this.database?.exec("PRAGMA user_version = 3");
      });
    }
    if (schemaVersion < 4) {
      this.transaction(() => {
        this.ensureSettingsColumn(
          "authentication_provider",
          "TEXT",
        );
        this.database?.exec("PRAGMA user_version = 4");
      });
    }
    if (schemaVersion < 5) {
      this.transaction(() => {
        this.ensureSettingsColumn("dictation_cues_enabled", "INTEGER NOT NULL DEFAULT 1");
        this.ensureSettingsColumn("meeting_cues_enabled", "INTEGER NOT NULL DEFAULT 1");
        this.ensureSettingsColumn("popup_sounds_enabled", "INTEGER NOT NULL DEFAULT 1");
        this.database?.exec("PRAGMA user_version = 5");
      });
    }
    if (schemaVersion < 6) {
      this.transaction(() => {
        this.database?.exec("UPDATE profile_and_settings SET notch_sound_enabled = 0");
        this.database?.exec("PRAGMA user_version = 6");
      });
    }
    if (schemaVersion < 7) {
      this.transaction(() => {
        this.ensureSettingsColumn("theme_mode", "TEXT NOT NULL DEFAULT 'system'");
        this.database?.exec("PRAGMA user_version = 7");
      });
    }
    if (schemaVersion < 8) {
      this.transaction(() => {
        this.ensureSettingsColumn("app_aware_tone_enabled", "INTEGER NOT NULL DEFAULT 1");
        this.ensureSettingsColumn("rewrite_shortcut_accelerator", "TEXT NOT NULL DEFAULT ''");
        this.ensureSettingsColumn("rewrite_selection_consent_granted", "INTEGER NOT NULL DEFAULT 0");
        this.database?.exec("PRAGMA user_version = 8");
      });
    }
    if (schemaVersion < 9) {
      this.transaction(() => {
        this.ensureHistoryColumn("result_kind", "TEXT");
        this.database?.exec("PRAGMA user_version = 9");
      });
    }
    if (schemaVersion < 10) {
      this.transaction(() => {
        this.ensureSettingsColumn("web_speech_preview_enabled", "INTEGER NOT NULL DEFAULT 0");
        this.ensureSettingsColumn("web_speech_preview_consent_granted", "INTEGER NOT NULL DEFAULT 0");
        this.database?.exec("PRAGMA user_version = 10");
      });
    }
    if (schemaVersion < 11) {
      this.transaction(() => {
        this.ensureSettingsColumn(
          "speech_language",
          "TEXT NOT NULL DEFAULT 'roman-urdu-english'",
        );
        this.database?.exec("PRAGMA user_version = 11");
      });
    }
    if (schemaVersion < 12) {
      this.transaction(() => {
        this.ensureSettingsColumn("meeting_recording_consent_granted", "INTEGER NOT NULL DEFAULT 0");
        this.ensureSettingsColumn("calendar_connect_banner_dismissed", "INTEGER NOT NULL DEFAULT 0");
        this.ensureMeetingColumn("summary_status", "TEXT NOT NULL DEFAULT 'ready'");
        this.ensureMeetingColumn("source_app", "TEXT");
        this.ensureMeetingColumn("decisions_json", "TEXT NOT NULL DEFAULT '[]'");
        this.ensureMeetingColumn("open_questions_json", "TEXT NOT NULL DEFAULT '[]'");
        this.ensureMeetingColumn("transcript_quality_note", "TEXT");
        this.database?.exec("PRAGMA user_version = 12");
      });
    }
    if (schemaVersion < 13) {
      this.transaction(() => {
        this.ensureSettingsColumn("insert_results_automatically", "INTEGER NOT NULL DEFAULT 1");
        this.ensureSettingsColumn("auto_create_gmail_draft", "INTEGER NOT NULL DEFAULT 0");
        this.ensureSettingsColumn("gmail_auto_draft_consent_granted", "INTEGER NOT NULL DEFAULT 0");
        this.database?.exec("PRAGMA user_version = 13");
      });
    }
    if (schemaVersion < 14) {
      this.transaction(() => {
        this.ensureMeetingColumn("transcript_turns_json", "TEXT NOT NULL DEFAULT '[]'");
        this.database?.exec("PRAGMA user_version = 14");
      });
    }
    if (schemaVersion < 15) {
      this.transaction(() => {
        this.ensureSettingsColumn("gmail_auto_draft_consent_declined", "INTEGER NOT NULL DEFAULT 0");
        this.database?.exec("PRAGMA user_version = 15");
      });
    }
    if (schemaVersion < 16) {
      this.transaction(() => {
        this.database?.exec(`
          CREATE TABLE IF NOT EXISTS guide_progress (
            account_id TEXT NOT NULL,
            guide_id TEXT NOT NULL,
            step_id TEXT NOT NULL,
            completed_at TEXT NOT NULL,
            PRIMARY KEY (account_id, guide_id, step_id)
          );
          CREATE INDEX IF NOT EXISTS idx_guide_progress_account ON guide_progress(account_id);
        `);
        this.database?.exec("PRAGMA user_version = 16");
      });
    }
    if (schemaVersion < 17) {
      this.transaction(() => {
        this.ensureSettingsColumn("meeting_reminders_enabled", "INTEGER NOT NULL DEFAULT 1");
        this.ensureSettingsColumn("meeting_reminder_lead_minutes", "INTEGER NOT NULL DEFAULT 5");
        this.database?.exec(`
          CREATE TABLE IF NOT EXISTS calendar_event_cache (
            account_id TEXT NOT NULL PRIMARY KEY,
            events_json TEXT NOT NULL,
            last_synced_at TEXT,
            updated_at TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS fired_meeting_reminders (
            account_id TEXT NOT NULL,
            reminder_key TEXT NOT NULL,
            fired_at TEXT NOT NULL,
            PRIMARY KEY (account_id, reminder_key)
          );
          CREATE INDEX IF NOT EXISTS idx_fired_reminders_account ON fired_meeting_reminders(account_id);
        `);
        this.database?.exec("PRAGMA user_version = 17");
      });
    }
    if (schemaVersion < 18) {
      this.transaction(() => {
        this.ensureSettingsColumn("show_meeting_summary_ready_card", "INTEGER NOT NULL DEFAULT 1");
        this.database?.exec("PRAGMA user_version = 18");
      });
    }
    if (schemaVersion < 19) {
      this.transaction(() => {
        const settings = this.database?.prepare(
          "SELECT shortcut_accelerator FROM profile_and_settings WHERE id = 1",
        ).get();
        if (settings) {
          this.database?.prepare(
            "UPDATE profile_and_settings SET shortcut_accelerator = ? WHERE id = 1",
          ).run(normalizeVoiceShortcutPreset(settings.shortcut_accelerator));
        }
        this.database?.exec("PRAGMA user_version = 19");
      });
    }
    if (schemaVersion < 20) {
      this.transaction(() => {
        this.ensureSettingsColumn("prompt_results_auto_insert", "INTEGER NOT NULL DEFAULT 0");
        this.database?.exec("PRAGMA user_version = 20");
      });
    }
    await this.migrateLegacyJson();
    this.recoverStuckMeetings();
  }

  private ensureHistoryColumn(column: string, definition: string): void {
    const database = this.getDatabase();
    const columns = database.prepare("PRAGMA table_info(history_entries)").all();
    if (columns.some((row) => requiredString(row, "name") === column)) return;
    database.exec(`ALTER TABLE history_entries ADD COLUMN ${column} ${definition}`);
  }

  private ensureSettingsColumn(column: string, definition: string): void {
    const database = this.getDatabase();
    const columns = database.prepare("PRAGMA table_info(profile_and_settings)").all();
    if (columns.some((row) => requiredString(row, "name") === column)) return;
    database.exec(`ALTER TABLE profile_and_settings ADD COLUMN ${column} ${definition}`);
  }

  private ensureMeetingColumn(column: string, definition: string): void {
    const database = this.getDatabase();
    const columns = database.prepare("PRAGMA table_info(meetings)").all();
    if (columns.some((row) => requiredString(row, "name") === column)) return;
    database.exec(`ALTER TABLE meetings ADD COLUMN ${column} ${definition}`);
  }

  private recoverStuckMeetings(): void {
    this.getDatabase().prepare(`
      UPDATE meetings
      SET summary_status = 'failed', updated_at = ?
      WHERE summary_status = 'processing' AND tldr IS NULL
    `).run(new Date().toISOString());
  }

  private async assertMeetingAccount(expectedAccountKey: string | null): Promise<void> {
    await this.initialize();
    if (!expectedAccountKey || expectedAccountKey !== this.getActiveAccountKey()) {
      throw new Error("The meeting belongs to a different signed-in account.");
    }
  }

  private assertContactAccount(expectedAccountKey: string | null): void {
    if (!expectedAccountKey || expectedAccountKey !== this.getActiveAccountKey()) {
      throw new Error("The contacts belong to a different signed-in account.");
    }
  }

  private async migrateLegacyJson(): Promise<void> {
    const database = this.getDatabase();
    const migration = database.prepare(
      "SELECT value FROM store_metadata WHERE key = 'legacy_json_migration'",
    ).get();
    const migrationStatus = migration ? requiredString(migration, "value") : null;

    if (migrationStatus === "imported") {
      await this.archiveLegacyJson();
      return;
    }
    if (migrationStatus) return;

    let legacyContents: string;
    try {
      legacyContents = await readFile(this.legacyJsonPath, "utf8");
    } catch (error) {
      if (!isFileNotFound(error)) {
        throw new Error(`Could not read the legacy data file at ${this.legacyJsonPath}.`, { cause: error });
      }
      this.setMigrationStatus("no-legacy-file");
      return;
    }

    if (!this.isDatabaseEmpty()) {
      this.setMigrationStatus("skipped-existing-database");
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(legacyContents);
    } catch (error) {
      await this.rejectLegacyJson("The file is not valid JSON.", error);
      return;
    }
    const legacy = parseLegacyDocument(parsed);
    if (!legacy) {
      await this.rejectLegacyJson("The document is incomplete or has an unsupported structure.");
      return;
    }

    this.transaction(() => {
      for (const entry of legacy.history) this.insertHistoryEntry(entry);
      for (const server of legacy.mcpServers) this.insertMcpServer(server);
      if (legacy.workspace) this.writeWorkspace(sanitizeLegacyWorkspace(legacy.workspace));
      database.prepare(
        "INSERT INTO store_metadata (key, value) VALUES ('legacy_json_migration', 'imported')",
      ).run();
    });
    await this.archiveLegacyJson();
  }

  private async rejectLegacyJson(reason: string, cause?: unknown): Promise<void> {
    try {
      const backupPath = await this.backupLegacyJson();
      const message = `Ignoring legacy Voxly data (${reason}) and starting with a clean SQLite store. ` +
        `The original file was backed up to ${backupPath}.`;
      if (cause === undefined) console.warn(message);
      else console.warn(message, cause);
    } catch (backupError) {
      console.warn(
        `Ignoring legacy Voxly data (${reason}) and starting with a clean SQLite store, ` +
        `but the original file could not be fully backed up at ${this.legacyJsonPath}.`,
        backupError,
      );
    }
    this.setMigrationStatus("invalid-legacy-file");
  }

  private async backupLegacyJson(): Promise<string> {
    const backupBase = `${this.legacyJsonPath}.bak`;
    let backupPath = backupBase;
    for (let suffix = 1; ; suffix += 1) {
      backupPath = suffix === 1 ? backupBase : `${backupBase}-${suffix - 1}`;
      try {
        await copyFile(this.legacyJsonPath, backupPath, constants.COPYFILE_EXCL);
        break;
      } catch (error) {
        if (isFileAlreadyExists(error)) continue;
        throw new Error(`Could not create a backup at ${backupPath}.`, { cause: error });
      }
    }
    try {
      await unlink(this.legacyJsonPath);
    } catch (error) {
      throw new Error(
        `A backup was created at ${backupPath}, but the original legacy file could not be removed.`,
        { cause: error },
      );
    }
    return backupPath;
  }

  private async archiveLegacyJson(): Promise<void> {
    if (!(await fileExists(this.legacyJsonPath))) return;
    let archivedPath = `${this.legacyJsonPath}.migrated`;
    if (await fileExists(archivedPath)) {
      archivedPath = `${this.legacyJsonPath}.migrated-${Date.now()}`;
    }
    try {
      await rename(this.legacyJsonPath, archivedPath);
    } catch (error) {
      throw new Error(`SQLite data was imported, but the legacy file could not be archived at ${archivedPath}.`, {
        cause: error,
      });
    }
  }

  private isDatabaseEmpty(): boolean {
    const database = this.getDatabase();
    const tables = [
      "profile_and_settings",
      "history_entries",
      "meetings",
      "conversations",
      "personalization_rules",
      "contacts",
      "mcp_servers",
      "auth_sessions",
    ];
    return tables.every((table) => {
      const row = database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get();
      return row !== undefined && requiredNumber(row, "count") === 0;
    });
  }

  private setMigrationStatus(status: string): void {
    this.getDatabase().prepare(`
      INSERT INTO store_metadata (key, value) VALUES ('legacy_json_migration', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(status);
  }

  private writeWorkspace(workspace: WorkspaceState): void {
    const database = this.getDatabase();
    const { profile, preferences } = workspace;
    database.prepare(`
      INSERT INTO profile_and_settings (
        id, authenticated, authentication_provider, profile_name, profile_email, profile_role, onboarding_complete,
          launch_at_login, close_to_tray, theme_mode, speech_language, notch_enabled, notch_glow_enabled,
        notch_sound_enabled, dictation_cues_enabled, meeting_cues_enabled,
        popup_sounds_enabled, hold_to_talk_enabled, shortcut_mode,
        shortcut_accelerator, app_aware_tone_enabled, rewrite_shortcut_accelerator,
        rewrite_selection_consent_granted, web_speech_preview_enabled,
        web_speech_preview_consent_granted, meeting_recording_consent_granted,
        calendar_connect_banner_dismissed, microphone_permission, notifications,
        meeting_detection_enabled, meeting_detection_watched_apps_json,
        meeting_reminders_enabled, meeting_reminder_lead_minutes, show_meeting_summary_ready_card, writing_styles_json,
        insert_results_automatically, prompt_results_auto_insert, auto_create_gmail_draft,
        gmail_auto_draft_consent_granted, gmail_auto_draft_consent_declined, integration_google_calendar,
        integration_slack, integration_gmail
      ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        authenticated = excluded.authenticated,
        authentication_provider = excluded.authentication_provider,
        profile_name = excluded.profile_name,
        profile_email = excluded.profile_email,
        profile_role = excluded.profile_role,
        onboarding_complete = excluded.onboarding_complete,
        launch_at_login = excluded.launch_at_login,
        close_to_tray = excluded.close_to_tray,
        theme_mode = excluded.theme_mode,
        speech_language = excluded.speech_language,
        notch_enabled = excluded.notch_enabled,
        notch_glow_enabled = excluded.notch_glow_enabled,
        notch_sound_enabled = excluded.notch_sound_enabled,
        dictation_cues_enabled = excluded.dictation_cues_enabled,
        meeting_cues_enabled = excluded.meeting_cues_enabled,
        popup_sounds_enabled = excluded.popup_sounds_enabled,
        hold_to_talk_enabled = excluded.hold_to_talk_enabled,
        shortcut_mode = excluded.shortcut_mode,
        shortcut_accelerator = excluded.shortcut_accelerator,
        app_aware_tone_enabled = excluded.app_aware_tone_enabled,
        rewrite_shortcut_accelerator = excluded.rewrite_shortcut_accelerator,
        rewrite_selection_consent_granted = excluded.rewrite_selection_consent_granted,
        web_speech_preview_enabled = excluded.web_speech_preview_enabled,
        web_speech_preview_consent_granted = excluded.web_speech_preview_consent_granted,
        meeting_recording_consent_granted = excluded.meeting_recording_consent_granted,
        calendar_connect_banner_dismissed = excluded.calendar_connect_banner_dismissed,
        insert_results_automatically = excluded.insert_results_automatically,
        prompt_results_auto_insert = excluded.prompt_results_auto_insert,
        auto_create_gmail_draft = excluded.auto_create_gmail_draft,
        gmail_auto_draft_consent_granted = excluded.gmail_auto_draft_consent_granted,
        gmail_auto_draft_consent_declined = excluded.gmail_auto_draft_consent_declined,
        microphone_permission = excluded.microphone_permission,
        notifications = excluded.notifications,
        meeting_detection_enabled = excluded.meeting_detection_enabled,
        meeting_detection_watched_apps_json = excluded.meeting_detection_watched_apps_json,
        meeting_reminders_enabled = excluded.meeting_reminders_enabled,
        meeting_reminder_lead_minutes = excluded.meeting_reminder_lead_minutes,
        show_meeting_summary_ready_card = excluded.show_meeting_summary_ready_card,
        writing_styles_json = excluded.writing_styles_json,
        integration_google_calendar = excluded.integration_google_calendar,
        integration_slack = excluded.integration_slack,
        integration_gmail = excluded.integration_gmail
    `).run(
      asSqlBoolean(workspace.authenticated),
      workspace.authenticationProvider ?? (workspace.authenticated ? "local-preview" : null),
      profile.name,
      profile.email,
      profile.role,
      asSqlBoolean(profile.onboardingComplete),
      asSqlBoolean(preferences.launchAtLogin),
      asSqlBoolean(preferences.closeToTray),
      preferences.theme,
      preferences.speechLanguage ?? "roman-urdu-english",
      asSqlBoolean(preferences.notchEnabled),
      asSqlBoolean(preferences.notchGlowEnabled),
      asSqlBoolean(preferences.soundEnabled),
      asSqlBoolean(preferences.dictationCuesEnabled),
      asSqlBoolean(preferences.meetingCuesEnabled),
      asSqlBoolean(preferences.popupSoundsEnabled),
      asSqlBoolean(preferences.holdToTalkEnabled),
      preferences.shortcutMode,
      normalizeVoiceShortcutPreset(preferences.shortcutAccelerator),
      asSqlBoolean(preferences.appAwareToneEnabled ?? true),
      preferences.rewriteShortcutAccelerator ?? "",
      asSqlBoolean(preferences.rewriteSelectionConsentGranted ?? false),
      asSqlBoolean(preferences.webSpeechPreviewEnabled ?? false),
      asSqlBoolean(preferences.webSpeechPreviewConsentGranted ?? false),
      asSqlBoolean(preferences.meetingRecordingConsentGranted ?? false),
      asSqlBoolean(preferences.calendarConnectBannerDismissed ?? false),
      asSqlBoolean(preferences.microphonePermission),
      asSqlBoolean(preferences.notifications),
      asSqlBoolean(preferences.meetingDetectionEnabled),
      JSON.stringify(preferences.meetingDetectionWatchedApps),
      asSqlBoolean(preferences.meetingRemindersEnabled ?? true),
      normalizeLeadMinutes(preferences.meetingReminderLeadMinutes),
      asSqlBoolean(preferences.showMeetingSummaryReadyCard ?? true),
      JSON.stringify(preferences.writingStyles),
      asSqlBoolean(preferences.insertResultsAutomatically ?? true),
      asSqlBoolean(preferences.promptResultsAutoInsert ?? false),
      asSqlBoolean(preferences.autoCreateGmailDraft ?? false),
      asSqlBoolean(preferences.gmailAutoDraftConsentGranted ?? false),
      asSqlBoolean(preferences.gmailAutoDraftConsentDeclined ?? false),
      asSqlBoolean(preferences.integrations.googleCalendar),
      asSqlBoolean(preferences.integrations.slack),
      asSqlBoolean(preferences.integrations.gmail),
    );

    database.prepare("DELETE FROM personalization_rules").run();
    this.writePersonalization(preferences);

    database.prepare("DELETE FROM contacts").run();
    const accountKey = accountWorkspaceKeyFromState(workspace);
    if (accountKey) {
      const insertContact = database.prepare(`
        INSERT INTO contacts (id, account_key, display_name, email, aliases_json)
        VALUES (?, ?, ?, ?, ?)
      `);
      for (const contact of workspace.contacts ?? []) {
        if (!isContact(contact)) throw new Error("The workspace contains an invalid contact.");
        insertContact.run(
          contact.id,
          accountKey,
          contact.displayName.trim(),
          contact.email.trim().toLowerCase(),
          JSON.stringify(contact.aliases.map((alias) => alias.trim()).filter(Boolean)),
        );
      }
    }

    database.prepare("DELETE FROM meetings").run();
    for (const meeting of workspace.meetings) this.insertMeeting(meeting);

    database.prepare("DELETE FROM messages").run();
    database.prepare("DELETE FROM conversations").run();
    const insertConversation = database.prepare(
      "INSERT INTO conversations (id, title, updated_at) VALUES (?, ?, ?)",
    );
    const insertMessage = database.prepare(`
      INSERT INTO messages (id, conversation_id, role, content, created_at, position)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const conversation of workspace.conversations) {
      insertConversation.run(conversation.id, conversation.title, conversation.updatedAt);
      conversation.messages.forEach((message, position) => {
        insertMessage.run(
          message.id,
          conversation.id,
          message.role,
          message.content,
          message.createdAt,
          position,
        );
      });
    }

  }

  private writePersonalization(preferences: Preferences): void {
    const database = this.getDatabase();
    const now = new Date().toISOString();
    const insertRule = database.prepare(`
      INSERT INTO personalization_rules (id, kind, label, content, position, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    if (preferences.customInstructions.trim()) {
      insertRule.run(
        "custom-instructions",
        "custom_instructions",
        "Custom instructions",
        preferences.customInstructions,
        0,
        now,
        now,
      );
    }
    preferences.snippets.forEach((snippet, position) => {
      insertRule.run(
        `snippet:${snippet.id}`,
        "snippet",
        snippet.label,
        snippet.content,
        position,
        now,
        now,
      );
    });
    preferences.dictionary.forEach((word, position) => {
      insertRule.run(
        `dictionary:${position}`,
        "dictionary_entry",
        word,
        word,
        position,
        now,
        now,
      );
    });
  }

  private insertMeeting(meeting: Meeting): void {
    const database = this.getDatabase();
    const historyDuration = database.prepare(`
      SELECT duration_ms FROM history_entries
      WHERE meeting_id = ? AND mode = 'meeting'
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    `).get(meeting.id);
    const durationMs = historyDuration
      ? requiredNumber(historyDuration, "duration_ms")
      : Math.round(meeting.durationMinutes * 60_000);
    const now = new Date().toISOString();
    const summary = meeting.summary;
    database.prepare(`
      INSERT INTO meetings (
        id, title, status, transcript, tldr, key_points_json, action_items_json,
        summary_title, duration_ms, created_at, updated_at, starts_at,
        duration_minutes, attendees_json, platform, join_url, notes,
        summary_status, source_app, decisions_json, open_questions_json,
        transcript_quality_note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        status = excluded.status,
        transcript = excluded.transcript,
        tldr = excluded.tldr,
        key_points_json = excluded.key_points_json,
        action_items_json = excluded.action_items_json,
        summary_title = excluded.summary_title,
        duration_ms = excluded.duration_ms,
        updated_at = excluded.updated_at,
        starts_at = excluded.starts_at,
        duration_minutes = excluded.duration_minutes,
        attendees_json = excluded.attendees_json,
        platform = excluded.platform,
        join_url = excluded.join_url,
        notes = excluded.notes,
        summary_status = excluded.summary_status,
        source_app = excluded.source_app,
        decisions_json = excluded.decisions_json,
        open_questions_json = excluded.open_questions_json,
        transcript_quality_note = excluded.transcript_quality_note
    `).run(
      meeting.id,
      meeting.title,
      meeting.status === "processing" || meeting.status === "failed" ? "completed" : meeting.status,
      meeting.transcript ?? null,
      summary?.tldr ?? null,
      JSON.stringify(summary?.keyPoints ?? []),
      JSON.stringify(summary?.actionItems ?? []),
      summary?.title ?? null,
      durationMs,
      meeting.startsAt,
      now,
      meeting.startsAt,
      meeting.durationMinutes,
      JSON.stringify(meeting.attendees),
      meeting.platform,
      meeting.joinUrl ?? null,
      meeting.notes,
      meeting.summaryStatus ??
        (meeting.status === "processing" || meeting.status === "failed" ? meeting.status : "ready"),
      meeting.sourceApp ?? null,
      JSON.stringify(summary?.decisions ?? []),
      JSON.stringify(summary?.openQuestions ?? []),
      summary?.transcriptQualityNote ?? null,
    );
  }

  private insertHistoryEntry(entry: HistoryEntry): void {
    this.getDatabase().prepare(`
      INSERT INTO history_entries (
        id, mode, title, raw_transcript, output_text, target_app, result_kind,
        word_count, duration_ms, meeting_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        mode = excluded.mode,
        title = excluded.title,
        raw_transcript = excluded.raw_transcript,
        output_text = excluded.output_text,
        target_app = excluded.target_app,
        result_kind = excluded.result_kind,
        word_count = excluded.word_count,
        duration_ms = excluded.duration_ms,
        meeting_id = excluded.meeting_id,
        created_at = excluded.created_at
    `).run(
      entry.id,
      entry.mode,
      entry.title,
      entry.inputText,
      entry.outputText,
      entry.targetApp ?? null,
      entry.resultKind ?? null,
      entry.wordCount,
      Math.round(entry.durationSeconds * 1000),
      entry.meetingId ?? null,
      entry.createdAt,
    );
    if (entry.mode === "meeting" && entry.meetingId) {
      this.getDatabase().prepare(
        "UPDATE meetings SET duration_ms = ?, updated_at = ? WHERE id = ?",
      ).run(Math.round(entry.durationSeconds * 1000), new Date().toISOString(), entry.meetingId);
    }
  }

  private insertMcpServer(server: StoredMcpServer): void {
    this.getDatabase().prepare(`
      INSERT INTO mcp_servers (
        id, name, command, args_json, environment_keys_json, encrypted_environment
      ) VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      server.id,
      server.name,
      server.command,
      JSON.stringify(server.args),
      JSON.stringify(server.environmentKeys),
      server.encryptedEnvironment,
    );
  }

  private readWorkspace(settings: DatabaseRow): WorkspaceState {
    const database = this.getDatabase();
    const snippets = database.prepare(`
      SELECT id, label, content FROM personalization_rules
      WHERE kind = 'snippet' ORDER BY position
    `).all().map((row) => ({
      id: requiredString(row, "id").slice("snippet:".length),
      label: requiredString(row, "label"),
      content: requiredString(row, "content"),
    }));
    const dictionary = database.prepare(`
      SELECT content FROM personalization_rules
      WHERE kind = 'dictionary_entry' ORDER BY position
    `).all().map((row) => requiredString(row, "content"));
    const instructions = database.prepare(`
      SELECT content FROM personalization_rules WHERE kind = 'custom_instructions' LIMIT 1
    `).get();

    const integrations = {
      googleCalendar: sqlBoolean(settings, "integration_google_calendar"),
      slack: sqlBoolean(settings, "integration_slack"),
      gmail: sqlBoolean(settings, "integration_gmail"),
    };
    const preferences: Preferences = {
      launchAtLogin: sqlBoolean(settings, "launch_at_login"),
      closeToTray: sqlBoolean(settings, "close_to_tray"),
      theme: normalizeThemeMode(settings, "theme_mode"),
      speechLanguage: normalizeSpeechLanguage(settings, "speech_language"),
      notchEnabled: sqlBoolean(settings, "notch_enabled"),
      notchGlowEnabled: sqlBoolean(settings, "notch_glow_enabled"),
      soundEnabled: sqlBoolean(settings, "notch_sound_enabled"),
      dictationCuesEnabled: sqlBoolean(settings, "dictation_cues_enabled"),
      meetingCuesEnabled: sqlBoolean(settings, "meeting_cues_enabled"),
      popupSoundsEnabled: sqlBoolean(settings, "popup_sounds_enabled"),
      holdToTalkEnabled: sqlBoolean(settings, "hold_to_talk_enabled"),
      shortcutMode: requiredString(settings, "shortcut_mode") === "toggle" ? "toggle" : "hold",
      shortcutAccelerator: normalizeVoiceShortcutPreset(
        requiredString(settings, "shortcut_accelerator"),
      ),
      appAwareToneEnabled: sqlBoolean(settings, "app_aware_tone_enabled"),
      rewriteShortcutAccelerator: requiredString(settings, "rewrite_shortcut_accelerator"),
      rewriteSelectionConsentGranted: sqlBoolean(settings, "rewrite_selection_consent_granted"),
      webSpeechPreviewEnabled: sqlBoolean(settings, "web_speech_preview_enabled"),
      webSpeechPreviewConsentGranted: sqlBoolean(settings, "web_speech_preview_consent_granted"),
      insertResultsAutomatically: sqlBoolean(settings, "insert_results_automatically"),
      promptResultsAutoInsert: settings.prompt_results_auto_insert === undefined
        ? false
        : sqlBoolean(settings, "prompt_results_auto_insert"),
      autoCreateGmailDraft: sqlBoolean(settings, "auto_create_gmail_draft"),
      gmailAutoDraftConsentGranted: sqlBoolean(settings, "gmail_auto_draft_consent_granted"),
      gmailAutoDraftConsentDeclined: sqlBoolean(settings, "gmail_auto_draft_consent_declined"),
      meetingRecordingConsentGranted: sqlBoolean(settings, "meeting_recording_consent_granted"),
      calendarConnectBannerDismissed: sqlBoolean(settings, "calendar_connect_banner_dismissed"),
      microphonePermission: sqlBoolean(settings, "microphone_permission"),
      notifications: sqlBoolean(settings, "notifications"),
      meetingDetectionEnabled: sqlBoolean(settings, "meeting_detection_enabled"),
      meetingDetectionWatchedApps: parseMeetingAppIds(settings, "meeting_detection_watched_apps_json"),
      meetingRemindersEnabled: settings.meeting_reminders_enabled === undefined
        ? true
        : sqlBoolean(settings, "meeting_reminders_enabled"),
      meetingReminderLeadMinutes: normalizeLeadMinutes(settings.meeting_reminder_lead_minutes),
      showMeetingSummaryReadyCard: settings.show_meeting_summary_ready_card === undefined
        ? true
        : sqlBoolean(settings, "show_meeting_summary_ready_card"),
      customInstructions: instructions ? requiredString(instructions, "content") : "",
      writingStyles: parseStringArray(settings, "writing_styles_json"),
      snippets,
      dictionary,
      integrations,
    };
    return {
      authenticated: sqlBoolean(settings, "authenticated"),
      authenticationProvider: nullableString(settings, "authentication_provider") === "google"
        ? "google"
        : sqlBoolean(settings, "authenticated")
          ? "local-preview"
          : null,
      profile: {
        name: requiredString(settings, "profile_name"),
        email: requiredString(settings, "profile_email"),
        role: requiredString(settings, "profile_role"),
        onboardingComplete: sqlBoolean(settings, "onboarding_complete"),
      },
      preferences,
      meetings: database.prepare("SELECT * FROM meetings ORDER BY starts_at").all()
        .map((row) => this.readMeeting(row)),
      conversations: this.readConversations(),
      contacts: this.readContactsForActiveAccount(),
    };
  }

  private readContactsForActiveAccount(): Contact[] {
    const accountKey = this.getActiveAccountKey();
    if (!accountKey) return [];
    return this.getDatabase().prepare(`
      SELECT id, display_name, email, aliases_json
      FROM contacts WHERE account_key = ? ORDER BY display_name COLLATE NOCASE
    `).all(accountKey).map((row) => ({
      id: requiredString(row, "id"),
      displayName: requiredString(row, "display_name"),
      email: requiredString(row, "email"),
      aliases: parseStringArray(row, "aliases_json"),
    }));
  }

  private readMeeting(row: DatabaseRow): Meeting {
    const summaryTitle = nullableString(row, "summary_title");
    const tldr = nullableString(row, "tldr");
    const keyPoints = parseMeetingKeyPoints(row, "key_points_json");
    const actionItems = parseMeetingActionItems(row, "action_items_json");
    const decisions = parseStringArray(row, "decisions_json");
    const openQuestions = parseStringArray(row, "open_questions_json");
    const transcriptTurns = parseMeetingTranscriptTurns(row, "transcript_turns_json");
    const transcriptQualityNote = nullableString(row, "transcript_quality_note");
    const summary = summaryTitle !== null
      ? {
          title: summaryTitle,
          tldr: tldr ?? "",
          keyPoints,
          decisions,
          actionItems,
          openQuestions,
          ...(transcriptQualityNote ? { transcriptQualityNote } : {}),
        }
      : undefined;
    const summaryStatus = requiredString(row, "summary_status");
    const meetingStatus = summaryStatus === "processing" || summaryStatus === "failed"
      ? summaryStatus
      : requiredString(row, "status");
    return {
      id: requiredString(row, "id"),
      title: requiredString(row, "title"),
      startsAt: requiredString(row, "starts_at"),
      durationMinutes: requiredNumber(row, "duration_minutes"),
      attendees: parseStringArray(row, "attendees_json"),
      platform: requiredString(row, "platform") as Meeting["platform"],
      joinUrl: nullableString(row, "join_url") ?? undefined,
      status: meetingStatus as Meeting["status"],
      sourceApp: nullableString(row, "source_app") ?? undefined,
      summaryStatus: summaryStatus === "processing" || summaryStatus === "failed"
        ? summaryStatus
        : "ready",
      notes: requiredString(row, "notes"),
      isRecording: false,
      transcript: nullableString(row, "transcript") ?? undefined,
      ...(transcriptTurns.length ? { transcriptTurns } : {}),
      summary,
    };
  }

  private readConversations(): Conversation[] {
    const database = this.getDatabase();
    const messages = database.prepare(`
      SELECT * FROM messages ORDER BY conversation_id, position
    `).all().map((row) => this.readMessage(row));
    const messagesByConversation = new Map<string, ConversationMessage[]>();
    for (const { conversation_id: conversationId, message } of messages) {
      const current = messagesByConversation.get(conversationId) ?? [];
      current.push(message);
      messagesByConversation.set(conversationId, current);
    }
    return database.prepare("SELECT * FROM conversations ORDER BY rowid").all().map((row) => {
      const id = requiredString(row, "id");
      return {
        id,
        title: requiredString(row, "title"),
        updatedAt: requiredString(row, "updated_at"),
        messages: messagesByConversation.get(id) ?? [],
      };
    });
  }

  private readMessage(row: DatabaseRow): { conversation_id: string; message: ConversationMessage } {
    return {
      conversation_id: requiredString(row, "conversation_id"),
      message: {
        id: requiredString(row, "id"),
        role: requiredString(row, "role") as ConversationMessage["role"],
        content: requiredString(row, "content"),
        createdAt: requiredString(row, "created_at"),
      },
    };
  }

  private readHistoryEntry(row: DatabaseRow): HistoryEntry {
    const targetApp = nullableString(row, "target_app");
    const resultKind = nullableString(row, "result_kind");
    if (resultKind !== null && !isAssistantIntent(resultKind)) {
      throw new Error("A history entry contains an invalid result kind.");
    }
    const meetingId = nullableString(row, "meeting_id");
    return {
      id: requiredString(row, "id"),
      mode: requiredString(row, "mode") as HistoryEntry["mode"],
      resultKind: resultKind ?? undefined,
      title: requiredString(row, "title"),
      inputText: requiredString(row, "raw_transcript"),
      outputText: requiredString(row, "output_text"),
      targetApp: targetApp ?? undefined,
      wordCount: requiredNumber(row, "word_count"),
      durationSeconds: requiredNumber(row, "duration_ms") / 1000,
      meetingId: meetingId ?? undefined,
      createdAt: requiredString(row, "created_at"),
    };
  }

  private readSnapshotFromDatabase(): PersistedSnapshot {
    const database = this.getDatabase();
    const settings = database.prepare("SELECT * FROM profile_and_settings WHERE id = 1").get();
    return {
      workspace: settings ? this.readWorkspace(settings) : null,
      history: database.prepare(
        "SELECT * FROM history_entries ORDER BY created_at DESC, rowid DESC",
      ).all().map((row) => this.readHistoryEntry(row)),
    };
  }

  private writeMetadata(key: string, value: string): void {
    this.getDatabase().prepare(`
      INSERT INTO store_metadata (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, value);
  }

  private writeAccountSnapshot(accountKey: string, snapshot: PersistedSnapshot): void {
    this.writeMetadata(`${ACCOUNT_SNAPSHOT_PREFIX}${accountKey}`, JSON.stringify(snapshot));
  }

  private readAccountSnapshot(accountKey: string): PersistedSnapshot | null {
    const row = this.getDatabase().prepare(
      "SELECT value FROM store_metadata WHERE key = ?",
    ).get(`${ACCOUNT_SNAPSHOT_PREFIX}${accountKey}`);
    if (!row) return null;
    let value: unknown;
    try {
      value = JSON.parse(requiredString(row, "value"));
    } catch (error) {
      throw new Error("The saved account workspace is corrupted.", { cause: error });
    }
    if (!isPersistedSnapshot(value)) {
      throw new Error("The saved account workspace has an invalid format.");
    }
    const snapshot = value as PersistedSnapshot;
    return {
      ...snapshot,
      workspace: snapshot.workspace ? normalizeStoredWorkspace(snapshot.workspace) : null,
    };
  }

  private restoreAccountSnapshot(snapshot: PersistedSnapshot | null): void {
    if (!snapshot) {
      this.clearActiveWorkspaceData();
      return;
    }
    if (snapshot.workspace) this.writeWorkspace(snapshot.workspace);
    else this.clearActiveWorkspaceData();
    const database = this.getDatabase();
    database.prepare("DELETE FROM history_entries").run();
    for (const entry of snapshot.history) this.insertHistoryEntry(entry);
  }

  private clearActiveWorkspaceData(): void {
    const database = this.getDatabase();
    database.prepare("DELETE FROM messages").run();
    database.prepare("DELETE FROM conversations").run();
    database.prepare("DELETE FROM history_entries").run();
    database.prepare("DELETE FROM meetings").run();
    database.prepare("DELETE FROM personalization_rules").run();
    database.prepare("DELETE FROM contacts").run();
    database.prepare("DELETE FROM profile_and_settings").run();
  }

  private readMcpServer(row: DatabaseRow): StoredMcpServer {
    return {
      id: requiredString(row, "id"),
      name: requiredString(row, "name"),
      command: requiredString(row, "command"),
      args: parseStringArray(row, "args_json"),
      environmentKeys: parseStringArray(row, "environment_keys_json"),
      encryptedEnvironment: nullableString(row, "encrypted_environment"),
    };
  }

  private transaction<T>(operation: () => T): T {
    const database = this.getDatabase();
    database.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      database.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        database.exec("ROLLBACK");
      } catch (rollbackError) {
        console.error("Could not roll back a local SQLite transaction.", rollbackError);
      }
      throw error;
    }
  }

  private getDatabase(): DatabaseSync {
    if (!this.database) throw new Error("The local SQLite database is not initialized.");
    return this.database;
  }
}

function parseLegacyDocument(value: unknown): LegacyStoreDocument | null {
  if (!isRecord(value)) return null;
  if (
    (value.version !== 1 && value.version !== 2) ||
    (value.workspace !== null && !isWorkspaceState(value.workspace)) ||
    !Array.isArray(value.history) ||
    !value.history.every(isHistoryEntry)
  ) return null;

  const mcpServers = value.version === 1 ? [] : value.mcpServers;
  if (!Array.isArray(mcpServers) || !mcpServers.every(isStoredMcpServer)) return null;
  return {
    version: value.version,
    workspace: value.workspace as WorkspaceState | null,
    history: value.history,
    mcpServers,
  };
}

function sanitizeLegacyWorkspace(workspace: WorkspaceState): WorkspaceState {
  const isDefaultSeedProfile =
    workspace.profile.name === "Alex Morgan" &&
    workspace.profile.email === "alex@example.com" &&
    workspace.profile.role === "Product designer" &&
    !workspace.profile.onboardingComplete;
  return {
    ...workspace,
    profile: isDefaultSeedProfile
      ? { name: "", email: "", role: "", onboardingComplete: false }
      : workspace.profile,
    preferences: {
      ...workspace.preferences,
      notchEnabled: workspace.preferences.notchEnabled ?? true,
      theme: workspace.preferences.theme === "light" || workspace.preferences.theme === "dark" || workspace.preferences.theme === "system"
        ? workspace.preferences.theme
        : "light",
      speechLanguage: isSpeechLanguage(workspace.preferences.speechLanguage)
        ? workspace.preferences.speechLanguage
        : "roman-urdu-english",
      notchGlowEnabled: workspace.preferences.notchGlowEnabled ?? true,
      soundEnabled: workspace.preferences.soundEnabled ??
        ("notchSoundEnabled" in workspace.preferences ? workspace.preferences.notchSoundEnabled : false) ?? true,
      dictationCuesEnabled: workspace.preferences.dictationCuesEnabled ?? true,
      meetingCuesEnabled: workspace.preferences.meetingCuesEnabled ?? true,
      popupSoundsEnabled: workspace.preferences.popupSoundsEnabled ?? true,
      meetingDetectionEnabled: workspace.preferences.meetingDetectionEnabled ?? false,
      meetingDetectionWatchedApps: Array.isArray(workspace.preferences.meetingDetectionWatchedApps)
        ? workspace.preferences.meetingDetectionWatchedApps.filter(isMeetingAppId)
        : [...DEFAULT_MEETING_DETECTION_APPS],
      meetingRemindersEnabled: workspace.preferences.meetingRemindersEnabled ?? true,
      meetingReminderLeadMinutes: normalizeLeadMinutes(workspace.preferences.meetingReminderLeadMinutes),
      showMeetingSummaryReadyCard: workspace.preferences.showMeetingSummaryReadyCard ?? true,
      appAwareToneEnabled: workspace.preferences.appAwareToneEnabled ?? true,
      rewriteShortcutAccelerator: workspace.preferences.rewriteShortcutAccelerator ?? "",
      rewriteSelectionConsentGranted: workspace.preferences.rewriteSelectionConsentGranted ?? false,
      webSpeechPreviewEnabled: workspace.preferences.webSpeechPreviewEnabled ?? false,
      webSpeechPreviewConsentGranted: workspace.preferences.webSpeechPreviewConsentGranted ?? false,
      meetingRecordingConsentGranted: workspace.preferences.meetingRecordingConsentGranted ?? false,
      calendarConnectBannerDismissed: workspace.preferences.calendarConnectBannerDismissed ?? false,
      insertResultsAutomatically: workspace.preferences.insertResultsAutomatically ?? true,
      promptResultsAutoInsert: workspace.preferences.promptResultsAutoInsert ?? false,
      autoCreateGmailDraft: workspace.preferences.autoCreateGmailDraft ?? false,
      gmailAutoDraftConsentGranted: workspace.preferences.gmailAutoDraftConsentGranted ?? false,
      gmailAutoDraftConsentDeclined: workspace.preferences.gmailAutoDraftConsentDeclined ?? false,
      writingStyles: isDefaultSeedProfile
        ? workspace.preferences.writingStyles.filter((style) => style !== "Clear and concise")
        : workspace.preferences.writingStyles,
    },
    meetings: workspace.meetings.filter((meeting) => !SAMPLE_RECORD_IDS.meetings.has(meeting.id)),
    conversations: workspace.conversations.filter(
      (conversation) => !SAMPLE_RECORD_IDS.conversations.has(conversation.id),
    ),
  };
}

function normalizeStoredWorkspace(workspace: WorkspaceState): WorkspaceState {
  const preferences = { ...workspace.preferences };
  Reflect.deleteProperty(preferences, "notchSoundVolume");
  return {
    ...workspace,
    meetings: workspace.meetings.map((meeting) => {
      const staleProcessing = meeting.status === "processing" ||
        meeting.summaryStatus === "processing";
      return {
        ...meeting,
        status: staleProcessing ? "failed" : meeting.status,
        summaryStatus: staleProcessing ? "failed" : meeting.summaryStatus ?? "ready",
      };
    }),
    preferences: {
      ...preferences,
      speechLanguage: isSpeechLanguage(workspace.preferences.speechLanguage)
        ? workspace.preferences.speechLanguage
        : "roman-urdu-english",
      appAwareToneEnabled: workspace.preferences.appAwareToneEnabled ?? true,
      rewriteShortcutAccelerator: workspace.preferences.rewriteShortcutAccelerator ?? "",
      rewriteSelectionConsentGranted: workspace.preferences.rewriteSelectionConsentGranted ?? false,
      meetingRecordingConsentGranted: workspace.preferences.meetingRecordingConsentGranted ?? false,
      calendarConnectBannerDismissed: workspace.preferences.calendarConnectBannerDismissed ?? false,
      meetingRemindersEnabled: workspace.preferences.meetingRemindersEnabled ?? true,
      meetingReminderLeadMinutes: normalizeLeadMinutes(workspace.preferences.meetingReminderLeadMinutes),
      showMeetingSummaryReadyCard: workspace.preferences.showMeetingSummaryReadyCard ?? true,
      insertResultsAutomatically: workspace.preferences.insertResultsAutomatically ?? true,
      promptResultsAutoInsert: workspace.preferences.promptResultsAutoInsert ?? false,
      autoCreateGmailDraft: workspace.preferences.autoCreateGmailDraft ?? false,
      gmailAutoDraftConsentGranted: workspace.preferences.gmailAutoDraftConsentGranted ?? false,
      gmailAutoDraftConsentDeclined: workspace.preferences.gmailAutoDraftConsentDeclined ?? false,
    },
    contacts: (workspace.contacts ?? []).filter(isContact),
  };
}

function isWorkspaceState(value: unknown): value is WorkspaceState {
  if (!isRecord(value) || !isRecord(value.profile) || !isRecord(value.preferences)) return false;
  const profile = value.profile;
  const preferences = value.preferences;
  const integrations = preferences.integrations;
  return (
    typeof value.authenticated === "boolean" &&
    (value.authenticationProvider === undefined ||
      value.authenticationProvider === null ||
      value.authenticationProvider === "google" ||
      value.authenticationProvider === "local-preview") &&
    typeof profile.name === "string" &&
    typeof profile.email === "string" &&
    typeof profile.role === "string" &&
    typeof profile.onboardingComplete === "boolean" &&
    typeof preferences.launchAtLogin === "boolean" &&
    typeof preferences.closeToTray === "boolean" &&
    typeof preferences.holdToTalkEnabled === "boolean" &&
    (preferences.shortcutMode === "hold" || preferences.shortcutMode === "toggle") &&
    typeof preferences.shortcutAccelerator === "string" &&
    (preferences.appAwareToneEnabled === undefined || typeof preferences.appAwareToneEnabled === "boolean") &&
    (preferences.rewriteShortcutAccelerator === undefined ||
      typeof preferences.rewriteShortcutAccelerator === "string") &&
    (preferences.rewriteSelectionConsentGranted === undefined ||
      typeof preferences.rewriteSelectionConsentGranted === "boolean") &&
    (preferences.speechLanguage === undefined || isSpeechLanguage(preferences.speechLanguage)) &&
    (preferences.webSpeechPreviewEnabled === undefined ||
      typeof preferences.webSpeechPreviewEnabled === "boolean") &&
    (preferences.webSpeechPreviewConsentGranted === undefined ||
      typeof preferences.webSpeechPreviewConsentGranted === "boolean") &&
    (preferences.meetingRecordingConsentGranted === undefined ||
      typeof preferences.meetingRecordingConsentGranted === "boolean") &&
    (preferences.calendarConnectBannerDismissed === undefined ||
      typeof preferences.calendarConnectBannerDismissed === "boolean") &&
    (preferences.insertResultsAutomatically === undefined ||
      typeof preferences.insertResultsAutomatically === "boolean") &&
    (preferences.promptResultsAutoInsert === undefined ||
      typeof preferences.promptResultsAutoInsert === "boolean") &&
    (preferences.autoCreateGmailDraft === undefined ||
      typeof preferences.autoCreateGmailDraft === "boolean") &&
    (preferences.gmailAutoDraftConsentGranted === undefined ||
      typeof preferences.gmailAutoDraftConsentGranted === "boolean") &&
    (preferences.gmailAutoDraftConsentDeclined === undefined ||
      typeof preferences.gmailAutoDraftConsentDeclined === "boolean") &&
    typeof preferences.microphonePermission === "boolean" &&
    typeof preferences.notifications === "boolean" &&
    (preferences.meetingDetectionEnabled === undefined || typeof preferences.meetingDetectionEnabled === "boolean") &&
    (preferences.meetingDetectionWatchedApps === undefined ||
      (Array.isArray(preferences.meetingDetectionWatchedApps) &&
        preferences.meetingDetectionWatchedApps.every(isMeetingAppId))) &&
    (preferences.meetingRemindersEnabled === undefined ||
      typeof preferences.meetingRemindersEnabled === "boolean") &&
    (preferences.showMeetingSummaryReadyCard === undefined ||
      typeof preferences.showMeetingSummaryReadyCard === "boolean") &&
    (preferences.meetingReminderLeadMinutes === undefined ||
      preferences.meetingReminderLeadMinutes === 1 ||
      preferences.meetingReminderLeadMinutes === 5 ||
      preferences.meetingReminderLeadMinutes === 10) &&
    typeof preferences.customInstructions === "string" &&
    Array.isArray(preferences.writingStyles) &&
    preferences.writingStyles.every((item) => typeof item === "string") &&
    Array.isArray(preferences.snippets) &&
    preferences.snippets.every(isSnippet) &&
    Array.isArray(preferences.dictionary) &&
    preferences.dictionary.every((item) => typeof item === "string") &&
    isRecord(integrations) &&
    typeof integrations.googleCalendar === "boolean" &&
    typeof integrations.slack === "boolean" &&
    typeof integrations.gmail === "boolean" &&
    Array.isArray(value.meetings) &&
    value.meetings.every(isMeeting) &&
    Array.isArray(value.conversations) &&
    value.conversations.every(isConversation) &&
    (value.contacts === undefined ||
      (Array.isArray(value.contacts) && value.contacts.every(isContact)))
  );
}

function isContact(value: unknown): value is Contact {
  return isRecord(value) &&
    typeof value.id === "string" && Boolean(value.id.trim()) &&
    typeof value.displayName === "string" && Boolean(value.displayName.trim()) &&
    typeof value.email === "string" &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email.trim()) &&
    Array.isArray(value.aliases) &&
    value.aliases.every((alias) => typeof alias === "string");
}

function normalizeLeadMinutes(value: unknown): 1 | 5 | 10 {
  return value === 1 || value === 5 || value === 10 ? value : 5;
}

function isGoogleCalendarEvent(value: unknown): value is GoogleCalendarEvent {
  return isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.startsAt === "string" &&
    typeof value.endsAt === "string" &&
    (value.meetLink === null || typeof value.meetLink === "string") &&
    (value.htmlLink === null || typeof value.htmlLink === "string") &&
    Array.isArray(value.attendees) &&
    value.attendees.every((item) => typeof item === "string") &&
    typeof value.status === "string" &&
    (value.attendeeCount === undefined || typeof value.attendeeCount === "number") &&
    (value.isAllDay === undefined || typeof value.isAllDay === "boolean") &&
    (value.selfResponseStatus === undefined || value.selfResponseStatus === null || typeof value.selfResponseStatus === "string");
}

function isPersistedSnapshot(value: unknown): value is PersistedSnapshot {
  return isRecord(value) &&
    (value.workspace === null || isWorkspaceState(value.workspace)) &&
    Array.isArray(value.history) &&
    value.history.every(isHistoryEntry);
}

function hasWorkspaceData(snapshot: PersistedSnapshot): boolean {
  return snapshot.workspace !== null || snapshot.history.length > 0;
}

function accountWorkspaceKey(identity: Pick<AccountWorkspaceIdentity, "provider" | "email">): string {
  const identityValue = `${identity.provider}\u0000${identity.email.trim().toLowerCase()}`;
  return `account:${createHash("sha256").update(identityValue).digest("hex")}`;
}

function accountWorkspaceKeyFromState(workspace: WorkspaceState): string | null {
  if (
    !workspace.authenticated ||
    (workspace.authenticationProvider !== "google" && workspace.authenticationProvider !== "local-preview") ||
    !workspace.profile.email.trim()
  ) return null;
  return accountWorkspaceKey({
    provider: workspace.authenticationProvider,
    email: workspace.profile.email,
  });
}

function isSnippet(value: unknown): boolean {
  return isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.label === "string" &&
    typeof value.content === "string";
}

function isMeeting(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.startsAt === "string" &&
    typeof value.durationMinutes === "number" &&
    Array.isArray(value.attendees) &&
    value.attendees.every((item) => typeof item === "string") &&
    ["Google Meet", "Zoom", "Microsoft Teams", "Webex", "Slack", "Discord", "Chrome", "Microsoft Edge", "Firefox", "In person"].includes(String(value.platform)) &&
    ["upcoming", "live", "completed", "processing", "failed"].includes(String(value.status)) &&
    typeof value.notes === "string" &&
    typeof value.isRecording === "boolean" &&
    (value.sourceApp === undefined || typeof value.sourceApp === "string") &&
    (value.summaryStatus === undefined ||
      ["ready", "processing", "failed"].includes(String(value.summaryStatus))) &&
    (value.transcript === undefined || typeof value.transcript === "string") &&
    (value.transcriptTurns === undefined ||
      (Array.isArray(value.transcriptTurns) && value.transcriptTurns.every((turn) =>
        isRecord(turn) &&
        (turn.speaker === "You" || turn.speaker === "Them") &&
        typeof turn.text === "string"))) &&
    (value.includeDesktopAudio === undefined || typeof value.includeDesktopAudio === "boolean") &&
    (value.joinUrl === undefined || typeof value.joinUrl === "string") &&
    (value.summary === undefined || isMeetingSummary(value.summary))
  );
}

function isMeetingSummary(value: unknown): boolean {
  return isRecord(value) &&
    typeof value.title === "string" &&
    typeof value.tldr === "string" &&
    Array.isArray(value.keyPoints) &&
    value.keyPoints.every((item) =>
      typeof item === "string" ||
      (isRecord(item) &&
        typeof item.topic === "string" &&
        typeof item.takeaway === "string" &&
        (item.subBullets === undefined ||
          (Array.isArray(item.subBullets) && item.subBullets.every((bullet) => typeof bullet === "string"))))) &&
    Array.isArray(value.actionItems) &&
    value.actionItems.every((item) =>
      typeof item === "string" ||
      (isRecord(item) &&
        typeof item.task === "string" &&
        (item.owner === undefined || typeof item.owner === "string") &&
        (item.dueDate === undefined || typeof item.dueDate === "string")),
    ) &&
    (value.decisions === undefined ||
      (Array.isArray(value.decisions) && value.decisions.every((item) => typeof item === "string"))) &&
    (value.openQuestions === undefined ||
      (Array.isArray(value.openQuestions) && value.openQuestions.every((item) => typeof item === "string"))) &&
    (value.transcriptQualityNote === undefined || typeof value.transcriptQualityNote === "string");
}

function isConversation(value: unknown): boolean {
  return isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.updatedAt === "string" &&
    Array.isArray(value.messages) &&
    value.messages.every(isConversationMessage);
}

function isConversationMessage(value: unknown): boolean {
  return isRecord(value) &&
    typeof value.id === "string" &&
    (value.role === "user" || value.role === "assistant") &&
    typeof value.content === "string" &&
    typeof value.createdAt === "string";
}

function isHistoryEntry(value: unknown): value is HistoryEntry {
  return isRecord(value) &&
    typeof value.id === "string" &&
    ["dictation", "assistant", "prompt", "meeting"].includes(String(value.mode)) &&
    typeof value.title === "string" &&
    typeof value.inputText === "string" &&
    typeof value.outputText === "string" &&
    typeof value.createdAt === "string" &&
    typeof value.durationSeconds === "number" &&
    typeof value.wordCount === "number" &&
    (value.resultKind === undefined || isAssistantIntent(value.resultKind)) &&
    (value.targetApp === undefined || typeof value.targetApp === "string") &&
    (value.meetingId === undefined || typeof value.meetingId === "string");
}

function isAssistantIntent(value: unknown): value is AssistantIntent {
  return typeof value === "string" && [
    "greeting",
    "email_draft",
    "short_message",
    "document",
    "rewrite",
    "summary",
    "code_prompt",
    "prompt_request",
    "capabilities",
    "question",
  ].includes(value);
}

function isStoredMcpServer(value: unknown): value is StoredMcpServer {
  return isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.command === "string" &&
    Array.isArray(value.args) &&
    value.args.every((argument) => typeof argument === "string") &&
    Array.isArray(value.environmentKeys) &&
    value.environmentKeys.every((key) => typeof key === "string") &&
    (typeof value.encryptedEnvironment === "string" || value.encryptedEnvironment === null);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(row: DatabaseRow, key: string): string {
  const value = row[key];
  if (typeof value !== "string") throw new Error(`SQLite column "${key}" is not text.`);
  return value;
}

function normalizeThemeMode(row: DatabaseRow, key: string): ThemeMode {
  const value = row[key];
  return value === "light" || value === "dark" || value === "system" ? value : "light";
}

function normalizeSpeechLanguage(row: DatabaseRow, key: string): SpeechLanguage {
  const value = row[key];
  return isSpeechLanguage(value) ? value : "roman-urdu-english";
}

function isSpeechLanguage(value: unknown): value is SpeechLanguage {
  return value === "auto" ||
    value === "english" ||
    value === "roman-urdu-english" ||
    value === "urdu";
}

function nullableString(row: DatabaseRow, key: string): string | null {
  const value = row[key];
  if (value === null) return null;
  if (typeof value !== "string") throw new Error(`SQLite column "${key}" is not nullable text.`);
  return value;
}

function requiredNumber(row: DatabaseRow, key: string): number {
  const value = row[key];
  if (typeof value !== "number" && typeof value !== "bigint") {
    throw new Error(`SQLite column "${key}" is not numeric.`);
  }
  return Number(value);
}

function sqlBoolean(row: DatabaseRow, key: string): boolean {
  const value = requiredNumber(row, key);
  if (value !== 0 && value !== 1) throw new Error(`SQLite column "${key}" is not boolean.`);
  return value === 1;
}

function parseStringArray(row: DatabaseRow, key: string): string[] {
  let value: unknown;
  try {
    value = JSON.parse(requiredString(row, key));
  } catch (error) {
    throw new Error(`SQLite column "${key}" contains invalid JSON.`, { cause: error });
  }
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error(`SQLite column "${key}" must contain a JSON string array.`);
  }
  return value;
}

function parseMeetingActionItems(
  row: DatabaseRow,
  key: string,
): Array<{ task: string; owner?: string; dueDate?: string }> {
  let value: unknown;
  try {
    value = JSON.parse(requiredString(row, key));
  } catch (error) {
    throw new Error(`SQLite column "${key}" contains invalid JSON.`, { cause: error });
  }
  if (!Array.isArray(value)) {
    throw new Error(`SQLite column "${key}" must contain a JSON array.`);
  }
  return value.flatMap((item) => {
    if (typeof item === "string") {
      const task = item.trim();
      return task ? [{ task }] : [];
    }
    if (!isRecord(item) || typeof item.task !== "string") {
      throw new Error(`SQLite column "${key}" contains an invalid action item.`);
    }
    const task = item.task.trim();
    const owner = typeof item.owner === "string" ? item.owner.trim() : "";
    const dueDate = typeof item.dueDate === "string" ? item.dueDate.trim() : "";
    return task ? [{ task, ...(owner ? { owner } : {}), ...(dueDate ? { dueDate } : {}) }] : [];
  });
}

function parseMeetingKeyPoints(
  row: DatabaseRow,
  key: string,
): Meeting["summary"] extends undefined
  ? never
  : Array<string | { topic: string; takeaway: string; subBullets?: string[] }> {
  let value: unknown;
  try {
    value = JSON.parse(requiredString(row, key));
  } catch (error) {
    throw new Error(`SQLite column "${key}" contains invalid JSON.`, { cause: error });
  }
  if (!Array.isArray(value)) throw new Error(`SQLite column "${key}" must contain a JSON array.`);
  const result: Array<string | { topic: string; takeaway: string; subBullets?: string[] }> = [];
  for (const item of value) {
    if (typeof item === "string") {
      if (item.trim()) result.push(item.trim());
      continue;
    }
    if (!isRecord(item) || typeof item.topic !== "string" || typeof item.takeaway !== "string") continue;
    const subBullets = Array.isArray(item.subBullets)
      ? item.subBullets.filter((bullet): bullet is string => typeof bullet === "string" && Boolean(bullet.trim()))
      : undefined;
    result.push({
      topic: item.topic.trim(),
      takeaway: item.takeaway.trim(),
      ...(subBullets?.length ? { subBullets } : {}),
    });
  }
  return result;
}

function parseMeetingTranscriptTurns(
  row: DatabaseRow,
  key: string,
): NonNullable<Meeting["transcriptTurns"]> {
  const raw = nullableString(row, key);
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw new Error(`SQLite column "${key}" contains invalid JSON.`, { cause: error });
  }
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (
      !isRecord(item) ||
      (item.speaker !== "You" && item.speaker !== "Them") ||
      typeof item.text !== "string" ||
      !item.text.trim()
    ) return [];
    return [{ speaker: item.speaker, text: item.text.trim() }];
  });
}

function parseMeetingAppIds(row: DatabaseRow, key: string): MeetingAppId[] {
  const values = parseStringArray(row, key);
  if (!values.every(isMeetingAppId)) {
    throw new Error(`SQLite column "${key}" contains an unsupported meeting app.`);
  }
  return [...new Set(values)];
}

function isMeetingAppId(value: unknown): value is MeetingAppId {
  return MEETING_DETECTION_APPS.some((app) => app.id === value);
}

function asSqlBoolean(value: boolean): number {
  return value ? 1 : 0;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (isFileNotFound(error)) return false;
    throw error;
  }
}

function isFileNotFound(error: unknown): error is NodeJS.ErrnoException {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

function isFileAlreadyExists(error: unknown): error is NodeJS.ErrnoException {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "EEXIST"
  );
}
