import { useEffect, useState } from "react";
import { AudioLines, ArrowRight, Command, Mic, X } from "lucide-react";

export function SpotlightPage() {
  const [isStarting, setIsStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function beginCapture() {
    if (isStarting) return;
    setError(null);
    setIsStarting(true);
    try {
      await window.voxly.beginDictation();
    } catch (cause) {
      console.error("Could not start dictation from the quick-capture window.", cause);
      setError("Voice capture could not be opened. Try again from the main workspace.");
      setIsStarting(false);
    }
  }

  async function close() {
    try {
      await window.voxly.closeSpotlight();
    } catch (cause) {
      console.error("Could not close the quick-capture window.", cause);
      setError("This window could not be closed.");
    }
  }

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Enter" && !isStarting) {
        event.preventDefault();
        void beginCapture();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isStarting]);

  return (
    <main className="spotlight-page">
      <header className="spotlight-header"><span className="spotlight-logo"><AudioLines size={17} /></span><span className="spotlight-brand">Voxly</span><span className="spotlight-caption">QUICK CAPTURE</span><button type="button" className="spotlight-close" onClick={() => void close()} aria-label="Close quick capture"><X size={15} /></button></header>
      <section className="spotlight-body"><span className="spotlight-mic"><Mic size={21} /></span><div><h1>What’s on your mind?</h1><p>Start a voice capture and keep the thought with your workspace.</p></div></section>
      <div className="spotlight-bar"><Mic size={14} /><span>Voice mode: Dictation</span><kbd>Enter to start</kbd></div>
      <button className="spotlight-start" onClick={() => void beginCapture()} disabled={isStarting}>{isStarting ? "Opening your workspace…" : "Start voice capture"}{isStarting ? null : <ArrowRight size={15} />}</button>
      <footer className="spotlight-footer"><span><Command size={12} /> Quick access</span><span>Audio stays on this device</span></footer>
      {error && <div className="spotlight-error" role="alert">{error}</div>}
    </main>
  );
}
