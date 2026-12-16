import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import {
  useLocation,
  useNavigate,
  useNavigationType,
  type Location,
} from "react-router-dom";
import { updateNavigationHistory } from "../../../shared/navigationHistory";

type AppNavigationValue = {
  canGoBack: boolean;
  goBack: (fallback?: string) => void;
};

const AppNavigationContext = createContext<AppNavigationValue | null>(null);

type Entry = Pick<Location, "key" | "pathname" | "search">;
const NAVIGATION_ROOTS = new Set([
  "/login",
  "/onboarding",
  "/shortcut",
  "/meeting-prompt",
  "/widget",
  "/spotlight",
]);

export function AppNavigationProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const navigate = useNavigate();
  const action = useNavigationType();
  const stack = useRef<Entry[]>([]);
  const [canGoBack, setCanGoBack] = useState(false);
  const goBack = useCallback((fallback = "/") => {
    if (stack.current.length > 1) navigate(-1);
    else if (location.pathname !== fallback) navigate(fallback, { replace: true });
  }, [location.pathname, navigate]);

  useLayoutEffect(() => {
    const current = {
      key: location.key,
      pathname: location.pathname,
      search: location.search,
    };
    if (NAVIGATION_ROOTS.has(current.pathname) ||
        NAVIGATION_ROOTS.has(stack.current.at(-1)?.pathname ?? "")) {
      stack.current = [current];
      setCanGoBack(false);
      return;
    }
    stack.current = updateNavigationHistory(stack.current, action, current);
    setCanGoBack(stack.current.length > 1);
  }, [action, location.key, location.pathname, location.search]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!event.altKey || event.key !== "ArrowLeft") return;
      event.preventDefault();
      goBack();
    }

    function onAuxClick(event: MouseEvent) {
      if (event.button !== 3) return;
      event.preventDefault();
      goBack();
    }

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("auxclick", onAuxClick);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("auxclick", onAuxClick);
    };
  }, [goBack]);

  const value: AppNavigationValue = { canGoBack, goBack };

  return (
    <AppNavigationContext.Provider value={value}>
      {children}
    </AppNavigationContext.Provider>
  );
}

function useAppNavigation(): AppNavigationValue {
  const value = useContext(AppNavigationContext);
  if (!value) throw new Error("App navigation must be used inside AppNavigationProvider.");
  return value;
}

export function BackButton({
  label = "Back",
  fallback,
  forceVisible = false,
  onClick,
}: {
  label?: string;
  fallback?: string;
  forceVisible?: boolean;
  onClick?: () => void;
}) {
  const { canGoBack, goBack } = useAppNavigation();
  if (!forceVisible && !canGoBack) return null;
  return (
    <button
      type="button"
      className="app-back-button"
      onClick={() => onClick ? onClick() : goBack(fallback)}
      aria-label={label}
    >
      <ArrowLeft size={16} aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}
