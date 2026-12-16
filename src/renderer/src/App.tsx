import { HashRouter, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { AppProvider, useApp } from "./state/AppContext";
import { AppShell } from "./components/AppShell";
import { ToastProvider } from "./components/ToastProvider";
import { GuideProgressProvider } from "./guides/GuideProgressContext";
import { LoginPage, OnboardingPage } from "./pages/AccessPages";
import {
  ConversationsPage,
  DashboardPage,
  HistoryPage,
  NotFoundPage,
  PlansPage,
  SettingsPage,
} from "./pages/WorkspacePages";
import { GuidesPage } from "./pages/GuidesPage";
import { MeetingsPage } from "./pages/MeetingsPage";
import { PersonalizationPage } from "./pages/PersonalizationPage";
import { FloatingWidgetPage } from "./pages/FloatingWidgetPage";
import { SpotlightPage } from "./pages/SpotlightPage";
import { ShortcutOverlayPage } from "./pages/ShortcutOverlayPage";
import { MeetingPromptPage } from "./pages/MeetingPromptPage";
import { AppNavigationProvider } from "./components/AppNavigation";
import { useEffect, useState } from "react";
import { AudioLines, CalendarDays, Mail, Mic, Sparkles } from "lucide-react";

function StartupSplash() {
  return (
    <main className="startup-splash" role="status" aria-live="polite">
      <div className="startup-splash-inner">
        <div className="startup-brand-mark"><Mic size={24} /></div>
        <span className="startup-brand-name">Voxly</span>
        <div className="startup-status">
          <span className="startup-status-dot" />
          <span>Setting things up...</span>
        </div>
        <div className="startup-feature-pills" aria-label="Voxly features">
          <span><Mic size={12} /> Voice & dictation</span>
          <span><Sparkles size={12} /> Assistant</span>
          <span><Mail size={12} /> Email drafts</span>
          <span><CalendarDays size={12} /> Meetings</span>
          <span><AudioLines size={12} /> Live transcription</span>
        </div>
      </div>
    </main>
  );
}

function GuardedRoutes() {
  const { state, ready } = useApp();
  const location = useLocation();
  const navigate = useNavigate();
  const [showStartup, setShowStartup] = useState(true);
  const [pendingNotchMeetingId, setPendingNotchMeetingId] = useState<string | null>(null);

  useEffect(() => window.voxly.onMeetingDetailRequested((meetingId) => {
    setPendingNotchMeetingId(meetingId);
    navigate("/meetings", { replace: true });
  }), [navigate]);

  useEffect(() => window.voxly.onOpenConversationRequested((conversationId) => {
    navigate("/conversations", { state: { openConversationId: conversationId } });
  }), [navigate]);

  useEffect(() => {
    if (!pendingNotchMeetingId || location.pathname !== "/meetings") return;
    const meetingId = pendingNotchMeetingId;
    setPendingNotchMeetingId(null);
    navigate(`/meetings/${meetingId}`);
  }, [location.key, location.pathname, navigate, pendingNotchMeetingId]);

  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => setShowStartup(false), 700);
    return () => window.clearTimeout(timer);
  }, [ready]);

  if (location.pathname === "/shortcut") return <ShortcutOverlayPage />;
  if (location.pathname === "/meeting-prompt") return <MeetingPromptPage />;
  if (!ready || showStartup) return <StartupSplash />;
  if (location.pathname === "/widget") return <FloatingWidgetPage />;
  if (location.pathname === "/spotlight") return <SpotlightPage />;
  if (location.pathname === "/login") {
    return state.authenticated ? (
      <Navigate to={state.profile.onboardingComplete ? "/" : "/onboarding"} replace />
    ) : (
      <LoginPage />
    );
  }
  if (!state.authenticated) return <Navigate to="/login" replace />;
  if (!state.profile.onboardingComplete && location.pathname !== "/onboarding") {
    return <Navigate to="/onboarding" replace />;
  }
  if (location.pathname === "/onboarding") return <OnboardingPage />;

  return (
    <GuideProgressProvider>
      <AppShell>
        <Routes>
          <Route path="/" element={<DashboardPage />} />
          <Route path="/meetings" element={<MeetingsPage />} />
          <Route path="/meetings/:meetingId" element={<MeetingsPage />} />
          <Route path="/history" element={<HistoryPage />} />
          <Route path="/conversations" element={<ConversationsPage />} />
          <Route path="/tutorials" element={<GuidesPage />} />
          <Route path="/tutorials/:guideId" element={<GuidesPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/personalization" element={<PersonalizationPage />} />
          <Route path="/plans" element={<PlansPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </AppShell>
    </GuideProgressProvider>
  );
}

export function App() {
  return (
    <AppProvider>
      <ToastProvider>
        <HashRouter>
          <AppNavigationProvider>
            <GuardedRoutes />
          </AppNavigationProvider>
        </HashRouter>
      </ToastProvider>
    </AppProvider>
  );
}
