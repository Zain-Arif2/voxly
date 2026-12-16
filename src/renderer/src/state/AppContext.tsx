import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  Conversation,
  ConversationMessage,
  HistoryEntry,
  HistoryFilter,
  Meeting,
  Preferences,
  Profile,
  WorkspaceState,
} from "../domain/models";
import type {
  AccountWorkspaceIdentity,
  GoogleAuthSession,
  PersistedSnapshot,
} from "../../../shared/contracts";
import {
  DEFAULT_MEETING_DETECTION_APPS,
  MEETING_DETECTION_APPS,
} from "../../../shared/contracts";
import type { ThemeMode } from "../../../shared/contracts";
import {
  DEFAULT_WEB_SPEECH_PREVIEW_CONSENT_GRANTED,
  DEFAULT_WEB_SPEECH_PREVIEW_ENABLED,
} from "../../../shared/speechPreviewPolicy";
import { normalizeVoiceShortcutPreset } from "../../../shared/voiceShortcuts";

const THEME_CACHE_KEY = "voxly.theme.v1";

const initialState: WorkspaceState = {
  authenticated: false,
  authenticationProvider: null,
  profile: {
    name: "",
    email: "",
    role: "",
    onboardingComplete: false,
  },
  preferences: {
    launchAtLogin: false,
    closeToTray: true,
    theme: "light",
    speechLanguage: "roman-urdu-english",
    notchEnabled: true,
    notchGlowEnabled: true,
    soundEnabled: false,
    dictationCuesEnabled: true,
    meetingCuesEnabled: true,
    popupSoundsEnabled: true,
    holdToTalkEnabled: false,
    shortcutMode: "hold",
    shortcutAccelerator: "ctrl-shift",
    appAwareToneEnabled: true,
    rewriteShortcutAccelerator: "",
    rewriteSelectionConsentGranted: false,
    insertResultsAutomatically: true,
    promptResultsAutoInsert: false,
    autoCreateGmailDraft: false,
    gmailAutoDraftConsentGranted: false,
    gmailAutoDraftConsentDeclined: false,
    webSpeechPreviewEnabled: DEFAULT_WEB_SPEECH_PREVIEW_ENABLED,
    webSpeechPreviewConsentGranted: DEFAULT_WEB_SPEECH_PREVIEW_CONSENT_GRANTED,
    meetingDetectionEnabled: false,
    meetingDetectionWatchedApps: [...DEFAULT_MEETING_DETECTION_APPS],
    meetingRemindersEnabled: true,
    meetingReminderLeadMinutes: 5,
    showMeetingSummaryReadyCard: true,
    meetingRecordingConsentGranted: false,
    calendarConnectBannerDismissed: false,
    microphonePermission: false,
    notifications: true,
    customInstructions: "",
    writingStyles: [],
    snippets: [],
    dictionary: [],
    integrations: { googleCalendar: false, slack: false, gmail: false },
  },
  meetings: [],
  conversations: [],
  contacts: [],
};

const sampleRecordIds = {
  meetings: new Set(["meet-1", "meet-2", "meet-3"]),
  conversations: new Set(["conversation-1"]),
};

function normalizeWorkspace(value: Partial<WorkspaceState>): WorkspaceState {
  const profile = { ...initialState.profile, ...value.profile };
  const isDefaultSeedProfile =
    profile.name === "Alex Morgan" &&
    profile.email === "alex@example.com" &&
    profile.role === "Product designer" &&
    !profile.onboardingComplete;
  const preferences = { ...(value.preferences ?? initialState.preferences) };
  Reflect.deleteProperty(preferences, "notchSoundVolume");
  const meetingDetectionWatchedApps = Array.isArray(preferences.meetingDetectionWatchedApps)
    ? preferences.meetingDetectionWatchedApps.filter((appId) =>
        MEETING_DETECTION_APPS.some((app) => app.id === appId),
      )
    : [...DEFAULT_MEETING_DETECTION_APPS];
  const writingStyles = Array.isArray(preferences.writingStyles)
    ? preferences.writingStyles
    : initialState.preferences.writingStyles;
  return {
    ...initialState,
    ...value,
    authenticationProvider: value.authenticationProvider === "google" ||
      value.authenticationProvider === "local-preview"
      ? value.authenticationProvider
      : value.authenticated ? "local-preview" : null,
    profile: isDefaultSeedProfile ? initialState.profile : profile,
    preferences: {
      ...initialState.preferences,
      ...preferences,
      shortcutAccelerator: normalizeVoiceShortcutPreset(preferences.shortcutAccelerator),
      notchEnabled: preferences.notchEnabled ?? true,
      theme: preferences.theme === "light" || preferences.theme === "dark" || preferences.theme === "system"
        ? preferences.theme
        : "light",
      speechLanguage: preferences.speechLanguage === "auto" ||
        preferences.speechLanguage === "english" ||
        preferences.speechLanguage === "urdu"
        ? preferences.speechLanguage
        : "roman-urdu-english",
      notchGlowEnabled: preferences.notchGlowEnabled ?? true,
      soundEnabled: preferences.soundEnabled ?? preferences.notchSoundEnabled ?? true,
      dictationCuesEnabled: preferences.dictationCuesEnabled ?? true,
      meetingCuesEnabled: preferences.meetingCuesEnabled ?? true,
      popupSoundsEnabled: preferences.popupSoundsEnabled ?? true,
      meetingDetectionEnabled: preferences.meetingDetectionEnabled === true,
      meetingDetectionWatchedApps,
      appAwareToneEnabled: preferences.appAwareToneEnabled ?? true,
      rewriteShortcutAccelerator: preferences.rewriteShortcutAccelerator ?? "",
      rewriteSelectionConsentGranted: preferences.rewriteSelectionConsentGranted ?? false,
      webSpeechPreviewEnabled: preferences.webSpeechPreviewEnabled ?? DEFAULT_WEB_SPEECH_PREVIEW_ENABLED,
      webSpeechPreviewConsentGranted:
        preferences.webSpeechPreviewConsentGranted ?? DEFAULT_WEB_SPEECH_PREVIEW_CONSENT_GRANTED,
      meetingRecordingConsentGranted: preferences.meetingRecordingConsentGranted ?? false,
      calendarConnectBannerDismissed: preferences.calendarConnectBannerDismissed ?? false,
      insertResultsAutomatically: preferences.insertResultsAutomatically ?? true,
      promptResultsAutoInsert: preferences.promptResultsAutoInsert ?? false,
      autoCreateGmailDraft: preferences.autoCreateGmailDraft ?? false,
      gmailAutoDraftConsentGranted: preferences.gmailAutoDraftConsentGranted ?? false,
      gmailAutoDraftConsentDeclined: preferences.gmailAutoDraftConsentDeclined ?? false,
      writingStyles: isDefaultSeedProfile
        ? writingStyles.filter((style) => style !== "Clear and concise")
        : writingStyles,
      integrations: {
        ...initialState.preferences.integrations,
        ...preferences.integrations,
      },
    },
    meetings: (Array.isArray(value.meetings) ? value.meetings : initialState.meetings)
      .filter((meeting) => !sampleRecordIds.meetings.has(meeting.id))
      .map((meeting) => ({ ...meeting, isRecording: false })),
    conversations: (Array.isArray(value.conversations) ? value.conversations : initialState.conversations)
      .filter((conversation) => !sampleRecordIds.conversations.has(conversation.id)),
    contacts: Array.isArray(value.contacts) ? value.contacts : [],
  };
}

function workspaceForIdentity(
  snapshot: PersistedSnapshot,
  identity: AccountWorkspaceIdentity | null,
): WorkspaceState {
  if (!identity) return initialState;
  const workspace = snapshot.workspace ? normalizeWorkspace(snapshot.workspace) : initialState;
  return {
    ...workspace,
    authenticated: true,
    authenticationProvider: identity.provider,
    profile: {
      ...workspace.profile,
      email: identity.email,
      ...(identity.name ? { name: identity.name } : {}),
    },
  };
}

function identityForWorkspace(workspace: WorkspaceState): AccountWorkspaceIdentity | null {
  if (
    !workspace.authenticated ||
    (workspace.authenticationProvider !== "google" && workspace.authenticationProvider !== "local-preview") ||
    !workspace.profile.email.trim()
  ) return null;
  return {
    provider: workspace.authenticationProvider,
    email: workspace.profile.email,
  };
}

interface AppContextValue {
  state: WorkspaceState;
  history: HistoryEntry[];
  ready: boolean;
  persistenceError: string | null;
  historyError: string | null;
  authError: string | null;
  clearPersistenceError: () => void;
  clearHistoryError: () => void;
  clearAuthError: () => void;
  refreshHistory: () => Promise<void>;
  clearHistory: (filter: HistoryFilter) => Promise<void>;
  signInLocalPreview: (email: string) => Promise<boolean>;
  signInWithGoogle: (session: GoogleAuthSession) => Promise<boolean>;
  signOut: () => Promise<void>;
  finishOnboarding: (profile: Pick<Profile, "name" | "role">) => void;
  updateProfile: (patch: Partial<Profile>) => void;
  updatePreferences: (patch: Partial<Preferences>) => void;
  addMeeting: (meeting: Omit<Meeting, "id" | "status" | "isRecording">) => Meeting;
  updateMeeting: (id: string, patch: Partial<Meeting>) => void;
  removeMeeting: (id: string) => void;
  addConversation: (title: string, firstMessage?: string) => Conversation;
  addMessage: (conversationId: string, message: ConversationMessage) => void;
  renameConversation: (id: string, title: string) => void;
  removeConversation: (id: string) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

function createId(prefix: string) {
  return `${prefix}-${crypto.randomUUID()}`;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<WorkspaceState>(initialState);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [persistenceError, setPersistenceError] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const skipWorkspaceSave = useRef(false);
  const snapshotPersistenceSkips = useRef(new WeakSet<WorkspaceState>());
  const accountRevision = useRef(0);

  useEffect(() => {
    if (!hydrated) return;
    const applyTheme = (mode: ThemeMode) => {
      const resolved = mode === "system"
        ? (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
        : mode;
      document.documentElement.dataset.theme = resolved;
      document.documentElement.style.colorScheme = resolved;
    };
    applyTheme(state.preferences.theme);
    try {
      if (window.localStorage.getItem(THEME_CACHE_KEY) !== state.preferences.theme) {
        window.localStorage.setItem(THEME_CACHE_KEY, state.preferences.theme);
      }
    } catch (error) {
      console.error("Could not cache Voxly's theme for the next window startup.", error);
    }

    if (state.preferences.theme !== "system") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = () => applyTheme("system");
    media.addEventListener("change", handleChange);
    return () => media.removeEventListener("change", handleChange);
  }, [hydrated, state.preferences.theme]);

  useEffect(() => {
    if (!hydrated) return;
    function handleThemeStorage(event: StorageEvent) {
      if (
        event.key !== THEME_CACHE_KEY ||
        (event.newValue !== "light" && event.newValue !== "dark" && event.newValue !== "system")
      ) return;
      const theme: ThemeMode = event.newValue;
      setState((current) => {
        if (current.preferences.theme === theme) return current;
        skipWorkspaceSave.current = true;
        return { ...current, preferences: { ...current.preferences, theme } };
      });
    }
    window.addEventListener("storage", handleThemeStorage);
    return () => window.removeEventListener("storage", handleThemeStorage);
  }, [hydrated]);

  useEffect(() => {
    let active = true;
    const unsubscribe = window.voxly.onAccountChanged((identity, snapshot) => {
      if (!active) return;
      accountRevision.current += 1;
      setState(workspaceForIdentity(snapshot, identity));
      setHistory(snapshot.history);
      setPersistenceError(null);
      setHistoryError(null);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const revisionAtStart = accountRevision.current;
    void (async () => {
      try {
        const existingSnapshot = await window.voxly.getSnapshot();
        if (!active || revisionAtStart !== accountRevision.current) return;
        const existingWorkspace = existingSnapshot.workspace
          ? normalizeWorkspace(existingSnapshot.workspace)
          : null;
        let identity: AccountWorkspaceIdentity | null = null;
        if (
          existingWorkspace?.authenticated &&
          existingWorkspace.authenticationProvider === "local-preview" &&
          existingWorkspace.profile.email
        ) {
          identity = {
            provider: "local-preview",
            email: existingWorkspace.profile.email,
          };
        } else if (
          existingWorkspace?.authenticated &&
          existingWorkspace.authenticationProvider === "google"
        ) {
          try {
            const authSession = await window.voxly.getGoogleAuthSession();
            if (authSession) {
              identity = { provider: "google", email: authSession.email, name: authSession.name };
            } else {
              setAuthError("The saved Google sign-in is unavailable. Sign in again to continue.");
            }
          } catch (error) {
            console.error("Could not restore the encrypted Google sign-in.", error);
            if (active) {
              setAuthError(error instanceof Error ? error.message : "The Google sign-in could not be restored.");
            }
          }
        }
        const snapshot = await window.voxly.switchAccount(
          identity,
          existingWorkspace ? identityForWorkspace(existingWorkspace) : null,
        );
        if (!active) return;
        setState(workspaceForIdentity(snapshot, identity));
        setHistory(snapshot.history);
        window.localStorage.removeItem("voxly.workspace.v1");
      } catch (error) {
        if (!active || revisionAtStart !== accountRevision.current) return;
        console.error("Could not load Voxly account data from SQLite.", error);
        setState(initialState);
        setHistory([]);
        setPersistenceError("Local account data could not be loaded. Changes may not persist.");
      } finally {
        if (active) setHydrated(true);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    if (snapshotPersistenceSkips.current.delete(state)) return;
    if (skipWorkspaceSave.current) {
      skipWorkspaceSave.current = false;
      return;
    }
    void window.voxly.saveWorkspace(state).then(
      () => setPersistenceError(null),
      (error: unknown) => {
        console.error("Could not save the Voxly workspace.", error);
        setPersistenceError("Your latest changes could not be saved on this device.");
      },
    );
  }, [hydrated, state]);

  useEffect(() => {
    const unsubscribe = window.voxly.onDetectedMeetingSaved(() => {
      const revision = accountRevision.current;
      void window.voxly.getSnapshot().then((snapshot) => {
        if (revision !== accountRevision.current) return;
        if (snapshot.workspace) {
          const restored = normalizeWorkspace(snapshot.workspace);
          snapshotPersistenceSkips.current.add(restored);
          setState(restored);
        }
        setHistory(snapshot.history);
      }).catch((error: unknown) => {
        console.error("Could not refresh the workspace after saving a detected meeting.", error);
        setPersistenceError("The detected meeting was saved, but the workspace could not be refreshed.");
      });
    });
    return unsubscribe;
  }, []);

  useEffect(() => {
    let active = true;
    const unsubscribe = window.voxly.onMeetingsChanged(() => {
      const revision = accountRevision.current;
      void window.voxly.getSnapshot().then((snapshot) => {
        if (!active || revision !== accountRevision.current) return;
        setState((current) => {
          const refreshed: WorkspaceState = {
            ...current,
            meetings: snapshot.workspace?.meetings ?? [],
            preferences: {
              ...current.preferences,
              meetingRecordingConsentGranted:
                snapshot.workspace?.preferences.meetingRecordingConsentGranted ?? false,
              calendarConnectBannerDismissed:
                snapshot.workspace?.preferences.calendarConnectBannerDismissed ?? false,
            },
          };
          snapshotPersistenceSkips.current.add(refreshed);
          return refreshed;
        });
      }).catch(() => {
        if (active) setPersistenceError("Meeting updates could not be refreshed from this device.");
      });
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => window.voxly.onRewriteSelectionConsentChanged((granted) => {
    setState((current) => ({
      ...current,
      preferences: { ...current.preferences, rewriteSelectionConsentGranted: granted },
    }));
  }), []);

  useEffect(() => window.voxly.onWorkspacePreferencesChanged((preferences) => {
    setState((current) => {
      const next: WorkspaceState = {
        ...current,
        preferences: { ...current.preferences, ...preferences },
      };
      snapshotPersistenceSkips.current.add(next);
      return next;
    });
  }), []);

  useEffect(() => window.voxly.onShortcutConversationSaved((conversation) => {
    setState((current) => {
      if (current.conversations.some((item) => item.id === conversation.id)) return current;
      const next = {
        ...current,
        conversations: [conversation, ...current.conversations],
      };
      snapshotPersistenceSkips.current.add(next);
      return next;
    });
  }), []);

  useEffect(() => {
    let active = true;
    const unsubscribe = window.voxly.onHistoryChanged((_event) => {
      const revision = accountRevision.current;
      void window.voxly.getSnapshot().then((snapshot) => {
        if (active && revision === accountRevision.current) setHistory(snapshot.history);
      }).catch((error: unknown) => {
        console.error("Could not refresh history after saving a result.", error);
        if (active) setHistoryError("A saved result was created, but Dashboard history could not be refreshed.");
      });
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const clearPersistenceError = useCallback(() => setPersistenceError(null), []);
  const clearHistoryError = useCallback(() => setHistoryError(null), []);
  const refreshHistory = useCallback(async () => {
    const revision = accountRevision.current;
    try {
      const snapshot = await window.voxly.getSnapshot();
      if (revision !== accountRevision.current) return;
      setHistory(snapshot.history);
      setHistoryError(null);
    } catch (error) {
      console.error("Could not load Voxly history.", error);
      setHistoryError("History could not be loaded from this device.");
    }
  }, []);
  const clearHistory = useCallback(async (filter: HistoryFilter) => {
    const identity = identityForWorkspace(state);
    try {
      if (!identity) throw new Error("Sign in before clearing account history.");
      await window.voxly.clearHistory(filter, identity);
      await refreshHistory();
    } catch (error) {
      console.error("Could not clear Voxly history.", error);
      setHistoryError("History could not be cleared. Try again.");
    }
  }, [refreshHistory, state]);
  const clearAuthError = useCallback(() => setAuthError(null), []);
  const signInLocalPreview = useCallback(async (email: string) => {
    const identity: AccountWorkspaceIdentity = { provider: "local-preview", email };
    const snapshot = await window.voxly.switchAccount(identity, identityForWorkspace(state));
    const workspace = workspaceForIdentity(snapshot, identity);
    setState(workspace);
    setHistory(snapshot.history);
    setPersistenceError(null);
    setHistoryError(null);
    setAuthError(null);
    return workspace.profile.onboardingComplete;
  }, [state]);
  const signInWithGoogle = useCallback(async (session: GoogleAuthSession) => {
    const identity: AccountWorkspaceIdentity = {
      provider: "google",
      email: session.email,
      name: session.name,
    };
    const snapshot = await window.voxly.switchAccount(identity, identityForWorkspace(state));
    const workspace = workspaceForIdentity(snapshot, identity);
    setState(workspace);
    setHistory(snapshot.history);
    setPersistenceError(null);
    setHistoryError(null);
    setAuthError(null);
    return workspace.profile.onboardingComplete;
  }, [state]);
  const signOut = useCallback(async () => {
    const previousState = state;
    const previousIdentity = identityForWorkspace(previousState);
    skipWorkspaceSave.current = true;
    setState(initialState);
    setHistory([]);
    try {
      if (previousIdentity) await window.voxly.saveWorkspace(previousState);
      await window.voxly.switchAccount(null, previousIdentity);
      if (previousState.authenticationProvider === "google") {
        const result = await window.voxly.signOut();
        setAuthError(result.revoked
          ? null
          : "Signed out on this device, but Google token revocation could not be confirmed.");
      } else {
        setAuthError(null);
      }
    } catch (error) {
      console.error("Could not safely finish the account switch.", error);
      setAuthError(error instanceof Error ? error.message : "The account could not be switched safely.");
    }
  }, [state]);
  const finishOnboarding = useCallback((profile: Pick<Profile, "name" | "role">) => {
    setState((current) => ({
      ...current,
      authenticated: true,
      authenticationProvider: current.authenticationProvider ?? "local-preview",
      profile: { ...current.profile, ...profile, onboardingComplete: true },
    }));
  }, []);
  const updateProfile = useCallback((patch: Partial<Profile>) => {
    setState((current) => ({ ...current, profile: { ...current.profile, ...patch } }));
  }, []);
  const updatePreferences = useCallback((patch: Partial<Preferences>) => {
    setState((current) => ({
      ...current,
      preferences: { ...current.preferences, ...patch },
    }));
  }, []);
  const addMeeting = useCallback(
    (meeting: Omit<Meeting, "id" | "status" | "isRecording">) => {
      const created: Meeting = {
        ...meeting,
        id: createId("meeting"),
        status: "upcoming",
        isRecording: false,
      };
      setState((current) => ({ ...current, meetings: [created, ...current.meetings] }));
      return created;
    },
    [],
  );
  const updateMeeting = useCallback((id: string, patch: Partial<Meeting>) => {
    setState((current) => ({
      ...current,
      meetings: current.meetings.map((meeting) =>
        meeting.id === id ? { ...meeting, ...patch } : meeting,
      ),
    }));
  }, []);
  const removeMeeting = useCallback((id: string) => {
    setState((current) => ({
      ...current,
      meetings: current.meetings.filter((meeting) => meeting.id !== id),
    }));
  }, []);
  const addConversation = useCallback((title: string, firstMessage?: string) => {
    const now = new Date().toISOString();
    const created: Conversation = {
      id: createId("conversation"),
      title,
      updatedAt: now,
      messages: firstMessage
        ? [{ id: createId("message"), role: "user", content: firstMessage, createdAt: now }]
        : [],
    };
    setState((current) => ({ ...current, conversations: [created, ...current.conversations] }));
    return created;
  }, []);
  const addMessage = useCallback((conversationId: string, message: ConversationMessage) => {
    setState((current) => ({
      ...current,
      conversations: current.conversations.map((conversation) =>
        conversation.id === conversationId
          ? {
              ...conversation,
              messages: [...conversation.messages, message],
              updatedAt: message.createdAt,
            }
          : conversation,
      ),
    }));
  }, []);
  const renameConversation = useCallback((id: string, title: string) => {
    setState((current) => ({
      ...current,
      conversations: current.conversations.map((conversation) =>
        conversation.id === id ? { ...conversation, title } : conversation,
      ),
    }));
  }, []);
  const removeConversation = useCallback((id: string) => {
    setState((current) => ({
      ...current,
      conversations: current.conversations.filter((conversation) => conversation.id !== id),
    }));
  }, []);
  const value = useMemo(
    () => ({
      state,
      history,
      ready: hydrated,
      persistenceError,
      historyError,
      authError,
      clearPersistenceError,
      clearHistoryError,
      clearAuthError,
      refreshHistory,
      clearHistory,
      signInLocalPreview,
      signInWithGoogle,
      signOut,
      finishOnboarding,
      updateProfile,
      updatePreferences,
      addMeeting,
      updateMeeting,
      removeMeeting,
      addConversation,
      addMessage,
      renameConversation,
      removeConversation,
    }),
    [
      state,
      history,
      hydrated,
      persistenceError,
      historyError,
      authError,
      clearPersistenceError,
      clearHistoryError,
      clearAuthError,
      refreshHistory,
      clearHistory,
      signInLocalPreview,
      signInWithGoogle,
      signOut,
      finishOnboarding,
      updateProfile,
      updatePreferences,
      addMeeting,
      updateMeeting,
      removeMeeting,
      addConversation,
      addMessage,
      renameConversation,
      removeConversation,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) throw new Error("useApp must be used inside AppProvider.");
  return context;
}
