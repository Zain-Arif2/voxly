import { useState } from "react";
import { AudioLines, Mic, X } from "lucide-react";

export function FloatingWidgetPage() {
  const [requestPending, setRequestPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggleCapture() {
    if (requestPending) return;
    setRequestPending(true);
    setError(null);
    try {
      await window.voxly.showSpotlight();
    } catch (cause) {
      console.error("Could not request dictation from the floating widget.", cause);
      setError("Could not open the voice capture.");
    } finally {
      setRequestPending(false);
    }
  }

  async function minimize() {
    try {
      await window.voxly.minimizeWindow();
    } catch (cause) {
      console.error("Could not minimize the floating widget.", cause);
      setError("Could not minimize.");
    }
  }

  return <main
    className="floating-widget"
    data-testid="floating-widget"
    role="status"
    aria-label="Voxly voice shortcut"
  >
    <span className="floating-widget-resting-line" data-testid="floating-widget-resting-line" aria-label="Ready">
      <span className="floating-widget-resting-wave" aria-hidden="true"><i /><i /><i /><i /></span>
    </span>
    <div className="floating-widget-brand"><span className="floating-widget-mark"><AudioLines size={17} /></span><span>Voxly</span></div>
    <span className="floating-widget-status" role="status" aria-live="polite">{requestPending ? "Starting" : "Idle"}</span>
    <button type="button" className="floating-widget-action" onClick={() => void toggleCapture()} disabled={requestPending} aria-label="Start voice capture">{requestPending ? <span className="widget-spinner" /> : <Mic size={19} />}</button>
    <span className="floating-widget-hint">Quick capture</span>
    <button className="floating-widget-close" onClick={() => void minimize()} aria-label="Hide widget"><X size={15} /></button>
    {error && <span className="floating-widget-error" role="alert">{error}</span>}
  </main>;
}
