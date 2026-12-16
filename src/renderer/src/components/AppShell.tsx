import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  AudioLines,
  BookOpen,
  CalendarDays,
  ChevronDown,
  Command,
  CreditCard,
  Headphones,
  History as HistoryIcon,
  LayoutDashboard,
  LogOut,
  Menu,
  Mic2,
  Moon,
  Settings,
  Sparkles,
  Sun,
  UsersRound,
  X,
} from "lucide-react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { useApp } from "../state/AppContext";
import { ToastViewport } from "./ToastProvider";
import { getVoiceShortcutPreset } from "../../../shared/voiceShortcuts";
import { BackButton } from "./AppNavigation";

const primaryNavigation = [
  { to: "/", label: "Home", icon: LayoutDashboard },
  { to: "/meetings", label: "Meetings", icon: CalendarDays },
  { to: "/conversations", label: "Conversations", icon: UsersRound },
  { to: "/history", label: "History", icon: HistoryIcon },
];

const workspaceNavigation = [
  { to: "/tutorials", label: "Guides", icon: BookOpen },
  { to: "/personalization", label: "Personalization", icon: Sparkles },
  { to: "/settings", label: "Settings", icon: Settings },
];

function BrandMark() {
  return (
    <div className="brand-lockup" aria-label="Voxly">
      <span className="brand-mark"><AudioLines size={19} strokeWidth={2.2} /></span>
      <span className="brand-name">voxly</span>
    </div>
  );
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { state, signOut, updatePreferences } = useApp();
  const navigate = useNavigate();
  const [systemDark, setSystemDark] = useState(() =>
    window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const updateSystemTheme = () => setSystemDark(media.matches);
    media.addEventListener("change", updateSystemTheme);
    return () => media.removeEventListener("change", updateSystemTheme);
  }, []);
  const isDark = state.preferences.theme === "dark" ||
    (state.preferences.theme === "system" && systemDark);

  function toggleTheme() {
    updatePreferences({ theme: isDark ? "light" : "dark" });
  }

  return (
    <aside className="sidebar" aria-label="Main navigation">
      <div className="sidebar-top">
        <BrandMark />
        <div className="workspace-switcher" title={`${state.profile.name}’s workspace`}>
          <div className="workspace-avatar">{state.profile.name.slice(0, 1).toUpperCase()}</div>
          <div className="workspace-copy"><strong>{state.profile.name}’s workspace</strong><span>Personal</span></div>
          <ChevronDown size={15} className="workspace-chevron" aria-hidden="true" />
        </div>
      </div>
      <div className="sidebar-middle">
        <div className="sidebar-section-label" id="workspace-nav-label">Workspace</div>
        <nav className="sidebar-nav" aria-labelledby="workspace-nav-label">
          {primaryNavigation.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} end={to === "/"} onClick={onNavigate} title={label} aria-label={label} className={({ isActive }) => `nav-link${isActive ? " active" : ""}`}>
              <Icon size={18} strokeWidth={1.8} aria-hidden="true" /><span className="nav-label">{label}</span>
              {label === "Meetings" && <span className="nav-count">{state.meetings.length}</span>}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-section-label secondary-label" id="tools-nav-label">Your tools</div>
        <nav className="sidebar-nav" aria-labelledby="tools-nav-label">
          {workspaceNavigation.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} onClick={onNavigate} title={label} aria-label={label} className={({ isActive }) => `nav-link${isActive ? " active" : ""}`}>
              <Icon size={18} strokeWidth={1.8} aria-hidden="true" /><span className="nav-label">{label}</span>
            </NavLink>
          ))}
        </nav>
      </div>
      <div className="sidebar-bottom">
        <button
          className="sidebar-theme-toggle"
          type="button"
          role="switch"
          aria-checked={isDark}
          aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
          title={isDark ? "Light mode" : "Dark mode"}
          onClick={toggleTheme}
        >
          <span className="sidebar-theme-icon">{isDark ? <Moon size={16} aria-hidden="true" /> : <Sun size={16} aria-hidden="true" />}</span>
          <span className="sidebar-theme-label">{isDark ? "Dark mode" : "Light mode"}</span>
          <span className={`sidebar-theme-track${isDark ? " on" : ""}`} aria-hidden="true"><i /></span>
        </button>
        <div className="sidebar-shortcut-hint" aria-label="Voice shortcut" title={`Voice shortcut: ${getVoiceShortcutPreset(state.preferences.shortcutAccelerator).label}`}>
          <Command size={14} aria-hidden="true" />
          <span className="sidebar-shortcut-label">Voice shortcut</span>
          <kbd>{getVoiceShortcutPreset(state.preferences.shortcutAccelerator).label}</kbd>
        </div>
        <div className="sidebar-plan" title="Explore Voxly Plus">
          <span className="plan-icon"><CreditCard size={16} aria-hidden="true" /></span>
          <div className="sidebar-plan-copy"><strong>Make room for more</strong><span>Explore Voxly Plus</span></div>
          <NavLink to="/plans" aria-label="Explore plans" title="Explore plans">↗</NavLink>
        </div>
        <button
          className="profile-menu"
          onClick={() => {
            void signOut();
            navigate("/login");
          }}
          title={`Sign out (${state.profile.name})`}
          aria-label={`Sign out (${state.profile.name})`}
        >
          <span className="profile-avatar">{state.profile.name.slice(0, 1).toUpperCase()}</span>
          <span className="profile-copy"><strong>{state.profile.name}</strong><span>{state.authenticationProvider === "local-preview" ? "Local preview · device only" : state.profile.email}</span></span>
          <LogOut size={15} className="profile-signout-icon" aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}

function AppHeader({ onMenu }: { onMenu: () => void }) {
  const location = useLocation();
  const titles: Record<string, string> = {
    "/": "Home",
    "/meetings": "Meetings",
    "/conversations": "Conversations",
    "/history": "History",
    "/tutorials": "Guides",
    "/settings": "Settings",
    "/personalization": "Personalization",
    "/plans": "Plans",
  };
  const title = location.pathname.startsWith("/meetings/")
    ? "Meeting details"
    : titles[location.pathname] ?? "Workspace";
  const isMeetingDetail = location.pathname.startsWith("/meetings/");
  const isGuideDetail = location.pathname.startsWith("/tutorials/");
  const isConversations = location.pathname === "/conversations";
  const isHome = location.pathname === "/";
  const [shellError, setShellError] = useState<string | null>(null);

  async function openWidget() {
    try {
      await window.voxly.openFloatingWidget();
      setShellError(null);
    } catch (error) {
      console.error("Could not open the floating voice widget.", error);
      setShellError("The voice widget could not be opened.");
    }
  }

  async function showSpotlight() {
    try {
      await window.voxly.showSpotlight();
      setShellError(null);
    } catch (error) {
      console.error("Could not start voice capture from the shortcut.", error);
      setShellError("Voice capture could not be started.");
    }
  }

  return (
    <header className="app-header">
      <button className="mobile-menu icon-button" onClick={onMenu} aria-label="Open navigation"><Menu size={19} /></button>
      {isConversations || isHome
        ? null
        : isMeetingDetail || isGuideDetail
          ? <BackButton fallback={isMeetingDetail ? "/meetings" : "/tutorials"} forceVisible />
          : <BackButton />}
      <div className="header-title" aria-live="polite">{title}</div>
      <button className="command-button" onClick={showSpotlight}><Command size={15} /><span>Quick capture</span><kbd>Ctrl K</kbd></button>
      <div className="header-divider" />
      <button className="header-icon-button" onClick={openWidget} aria-label="Open floating voice widget"><Headphones size={18} /></button>
      <button className="header-icon-button" onClick={showSpotlight} aria-label="Start dictation"><Mic2 size={18} /></button>
      {shellError && <span className="header-error" role="alert">{shellError}</span>}
    </header>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [desktopSettingsError, setDesktopSettingsError] = useState<string | null>(null);
  const { state, persistenceError, historyError, clearPersistenceError, clearHistoryError } = useApp();
  const navigate = useNavigate();
  const location = useLocation();
  const pendingCapture = useRef(false);
  const previousLocation = useRef<{ key: string; pathname: string } | null>(null);
  const scrollPositions = useRef(new Map<string, number>());

  useLayoutEffect(() => {
    const scrollRegion = document.querySelector<HTMLElement>(".page-scroll");
    const previous = previousLocation.current;
    if (scrollRegion && previous) {
      scrollPositions.current.set(previous.key, scrollRegion.scrollTop);
    }
    if (scrollRegion) {
      scrollRegion.scrollTop = scrollPositions.current.get(location.key) ?? 0;
    }
    previousLocation.current = { key: location.key, pathname: location.pathname };
  }, [location.key, location.pathname]);

  useEffect(() => {
    const unsubscribe = window.voxly.onDictationRequested(() => {
      pendingCapture.current = true;
      if (location.pathname !== "/") {
        navigate("/");
      } else {
        window.dispatchEvent(new Event("voxly:toggle-voice-capture"));
        pendingCapture.current = false;
      }
    });
    return unsubscribe;
  }, [location.pathname, navigate]);

  useEffect(() => {
    if (location.pathname !== "/" || !pendingCapture.current) return undefined;
    const timer = window.setTimeout(() => {
      if (pendingCapture.current) {
        window.dispatchEvent(new Event("voxly:toggle-voice-capture"));
        pendingCapture.current = false;
      }
    }, 100);
    return () => window.clearTimeout(timer);
  }, [location.pathname]);

  useEffect(() => {
    void Promise.all([
      window.voxly.setLaunchAtLogin(state.preferences.launchAtLogin),
      window.voxly.setCloseToTray(state.preferences.closeToTray),
      window.voxly.setShortcutPreferences(
        state.preferences.holdToTalkEnabled,
        state.preferences.shortcutMode,
        state.preferences.shortcutAccelerator,
        state.preferences.rewriteShortcutAccelerator ?? "",
      ),
    ])
      .then(() => setDesktopSettingsError(null))
      .catch((error: unknown) => {
        console.error("Could not apply desktop preferences.", error);
        setDesktopSettingsError("Some desktop preferences could not be applied.");
      });
  }, [
    state.preferences.launchAtLogin,
    state.preferences.closeToTray,
    state.preferences.holdToTalkEnabled,
    state.preferences.shortcutMode,
    state.preferences.shortcutAccelerator,
    state.preferences.rewriteShortcutAccelerator,
  ]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        void window.voxly.showSpotlight().catch((error: unknown) => {
          console.error("Could not open quick capture from the keyboard shortcut.", error);
          setDesktopSettingsError("Quick capture could not be opened.");
        });
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (mobileNavOpen) {
        event.preventDefault();
        setMobileNavOpen(false);
        return;
      }
      const backdrop = document.querySelector<HTMLElement>(".modal-backdrop");
      if (!backdrop) return;
      const closeButton = backdrop.querySelector<HTMLButtonElement>(
        'button[aria-label*="Close"], button[aria-label*="Cancel"]',
      );
      const safeAction = closeButton ?? [...backdrop.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => /^(cancel|not now|close|dismiss)$/i.test(button.textContent?.trim() ?? ""));
      if (safeAction) {
        event.preventDefault();
        safeAction.click();
      }
    }
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [mobileNavOpen]);

  return (
    <div className="app-frame">
      <Sidebar onNavigate={() => setMobileNavOpen(false)} />
      {mobileNavOpen && (
        <div className="mobile-nav-overlay" onClick={() => setMobileNavOpen(false)}>
          <div className="mobile-nav-panel" onClick={(event) => event.stopPropagation()}>
            <button className="mobile-nav-close icon-button" onClick={() => setMobileNavOpen(false)} aria-label="Close navigation"><X size={18} /></button>
            <Sidebar onNavigate={() => setMobileNavOpen(false)} />
          </div>
        </div>
      )}
      <main className="app-main">
        <AppHeader onMenu={() => setMobileNavOpen(true)} />
        {(persistenceError || historyError || desktopSettingsError) && (
          <div className="persistence-banner" role="alert">
            <span>{persistenceError ?? historyError ?? desktopSettingsError}</span>
            <button onClick={() => { clearPersistenceError(); clearHistoryError(); setDesktopSettingsError(null); }}>Dismiss</button>
          </div>
        )}
        <div className="page-scroll">
          <div className="page-transition" key={location.pathname}>{children}</div>
        </div>
      </main>
      <ToastViewport />
    </div>
  );
}
