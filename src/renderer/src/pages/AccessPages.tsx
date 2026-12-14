import { useState, type FormEvent } from "react";
import { ArrowLeft, ArrowRight, AudioLines, Check, Command, Mic2, Sparkles } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useApp } from "../state/AppContext";

export function LoginPage() {
  const { authError, clearAuthError, signInLocalPreview, signInWithGoogle } = useApp();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isGoogleSubmitting, setIsGoogleSubmitting] = useState(false);

  async function signInGoogle() {
    setError(null);
    clearAuthError();
    setIsGoogleSubmitting(true);
    try {
      const session = await window.voxly.signInWithGoogle();
      if (!session) {
        setError("Google sign-in was cancelled.");
        return;
      }
      const onboardingComplete = await signInWithGoogle(session);
      navigate(onboardingComplete ? "/" : "/onboarding");
    } catch (cause) {
      console.error("Google sign-in could not be completed.", cause);
      setError(cause instanceof Error ? cause.message : "Google sign-in could not be completed.");
    } finally {
      setIsGoogleSubmitting(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalizedEmail = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setError("Enter a valid email address to continue.");
      return;
    }
    setError(null);
    setIsSubmitting(true);
    try {
      const onboardingComplete = await signInLocalPreview(normalizedEmail);
      navigate(onboardingComplete ? "/" : "/onboarding");
    } catch (cause) {
      console.error("Local account could not be activated.", cause);
      setError(cause instanceof Error ? cause.message : "The local account could not be activated.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="access-page">
      <div className="access-decoration access-decoration-one" />
      <div className="access-decoration access-decoration-two" />
      <div className="access-topbar"><div className="brand-lockup"><span className="brand-mark"><AudioLines size={19} /></span><span className="brand-name">voxly</span></div><span className="access-top-note">Your voice, in good company.</span></div>
      <main className="login-card">
        <div className="login-icon"><AudioLines size={23} /></div>
        <span className="eyebrow">WELCOME TO YOUR VOICE WORKSPACE</span>
        <h1>Make space for<br /><em>better thoughts.</em></h1>
        <p>Sign in to bring your notes, meetings, and ideas together.</p>
        <button type="button" className="button button-primary button-wide" onClick={() => void signInGoogle()} disabled={isGoogleSubmitting || isSubmitting}>
          {isGoogleSubmitting ? "Connecting to Google…" : "Continue with Google"} <ArrowRight size={16} />
        </button>
        <div className="login-footnote">Google sign-in uses your verified email and stores its session encrypted on this device.</div>
        <form onSubmit={submit} className="login-form">
          <label htmlFor="login-email">Local preview only · Work email</label>
          <input id="login-email" type="email" autoComplete="email" placeholder="you@company.com" value={email} onChange={(event) => setEmail(event.target.value)} />
          {(error || authError) && <span className="field-error" role="alert">{error || authError}</span>}
          <button type="submit" className="button button-secondary button-wide" disabled={isSubmitting || isGoogleSubmitting}>{isSubmitting ? "Preparing your local workspace…" : "Continue with local preview"} <ArrowRight size={16} /></button>
        </form>
        <div className="login-footnote"><span className="secure-dot" /> Local preview is device-only and is not a cloud account.</div>
      </main>
      <div className="access-footer">VOICE NOTES · MEETINGS · IDEAS</div>
    </div>
  );
}

type OnboardingVariant = "personal" | "team";

function resolveOnboardingSteps(variant: OnboardingVariant) {
  return [
    { key: "profile", label: variant === "team" ? "About your workspace" : "A little about you", icon: Sparkles },
    { key: "voice", label: "Set up your voice", icon: Mic2 },
    { key: "focus", label: variant === "team" ? "Choose a team focus" : "Choose your focus", icon: AudioLines },
  ];
}

const focusOptions: Record<OnboardingVariant, string[]> = {
  personal: [
    "Capture and organize my thoughts",
    "Write with more clarity",
    "Remember what happened in meetings",
  ],
  team: [
    "Share clear updates with my team",
    "Keep meeting actions easy to find",
    "Draft thoughtful follow-ups together",
  ],
};

export function OnboardingPage() {
  const { state, finishOnboarding, updatePreferences } = useApp();
  const navigate = useNavigate();
  const [variant, setVariant] = useState<OnboardingVariant>("personal");
  const [step, setStep] = useState(0);
  const [name, setName] = useState(state.profile.name);
  const [role, setRole] = useState(state.profile.role);
  const [focus, setFocus] = useState("Capture and organize my thoughts");
  const [isFinishing, setIsFinishing] = useState(false);
  const onboardingSteps = resolveOnboardingSteps(variant);
  const currentStep = onboardingSteps[step];
  const StepIcon = currentStep.icon;

  function complete() {
    setIsFinishing(true);
    updatePreferences({ customInstructions: `This is a ${variant} workspace. Help me ${focus.toLowerCase()}.` });
    finishOnboarding({ name: name.trim() || "Voxly member", role: role.trim() || "Curious human" });
    navigate("/");
  }

  return (
    <div className="onboarding-page">
      <header className="onboarding-header">
        <div className="brand-lockup"><span className="brand-mark"><AudioLines size={19} /></span><span className="brand-name">voxly</span></div>
        <div
          className="onboarding-progress"
          role="progressbar"
          aria-label="Onboarding progress"
          aria-valuemin={1}
          aria-valuemax={onboardingSteps.length}
          aria-valuenow={step + 1}
          aria-valuetext={`Step ${step + 1} of ${onboardingSteps.length}: ${currentStep.label}`}
        >
          <span>YOUR WORKSPACE, YOUR WAY</span><strong>{step + 1}<i> / {onboardingSteps.length}</i></strong>
        </div>
      </header>
      <div className="onboarding-layout">
        <aside className="onboarding-steps">
          <ol className="onboarding-step-list">
            {onboardingSteps.map((item, index) => {
              const Icon = item.icon;
              return <li key={item.key} aria-current={step === index ? "step" : undefined} className={`onboarding-step${step === index ? " current" : ""}${step > index ? " done" : ""}`}><span className="step-marker">{step > index ? <Check size={15} /> : <Icon size={15} />}</span><span>{item.label}</span></li>;
            })}
          </ol>
          <div className="onboarding-side-note"><span className="onboarding-orbit"><AudioLines size={25} /></span><strong>Start where you are.</strong><p>You can adjust all of these choices whenever you like.</p></div>
        </aside>
        <main className="onboarding-card">
          <div className="onboarding-card-icon"><StepIcon size={22} /></div>
          {step === 0 && <>
            <span className="eyebrow">FIRST, THE BASICS</span><h1>What should we<br /><em>call you?</em></h1><p>A name helps make your workspace feel like yours.</p>
            <div className="onboarding-fields"><label>Your name<input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Your name" /></label><label>What do you do?<input value={role} onChange={(event) => setRole(event.target.value)} placeholder="e.g. Product designer" /></label><div className="variant-choice"><span>How will you use Voxly?</span><div><button type="button" className={variant === "personal" ? "selected" : ""} onClick={() => { setVariant("personal"); setFocus(focusOptions.personal[0]); }}>Just me</button><button type="button" className={variant === "team" ? "selected" : ""} onClick={() => { setVariant("team"); setFocus(focusOptions.team[0]); }}>With my team</button></div></div></div>
          </>}
          {step === 1 && <>
            <span className="eyebrow">VOICE SETUP</span><h1>Make your voice<br /><em>feel at home.</em></h1><p>Voxly needs microphone access to capture dictation. You can decide now or grant it the first time you record.</p>
            <div className="permission-card"><div className="permission-icon"><Mic2 size={20} /></div><div><strong>Microphone access</strong><span>Recorded audio is sent to Groq when you finish. Live preview may use Chromium’s speech service.</span></div><span className="optional-pill">OPTIONAL</span></div>
            <div className="inline-alert"><Command size={15} /><span>Use your configured shortcut to capture without opening the workspace.</span></div>
            <div className="onboarding-integrations-note"><Sparkles size={15} /><span>Google Calendar and MCP connections are optional and can be added later in Settings.</span></div>
          </>}
          {step === 2 && <>
            <span className="eyebrow">MAKE IT YOURS</span><h1>What would you like<br />to <em>make easier?</em></h1><p>Pick a starting point. You can change your preferences any time.</p>
            <div className="focus-options">
              {focusOptions[variant].map((item) => <button key={item} className={`focus-option${focus === item ? " chosen" : ""}`} onClick={() => setFocus(item)}><span className="focus-radio">{focus === item && <span />}</span><span>{item}</span></button>)}
            </div>
          </>}
          <div className="onboarding-actions">
            {step > 0 ? <button className="button button-quiet" onClick={() => setStep((value) => value - 1)}><ArrowLeft size={15} /> Back</button> : <span />}
            {step < onboardingSteps.length - 1 ? <button className="button button-primary" onClick={() => setStep((value) => value + 1)}>Continue <ArrowRight size={15} /></button> : <button className="button button-primary" onClick={complete} disabled={isFinishing}>{isFinishing ? "Setting things up…" : "Open my workspace"} <ArrowRight size={15} /></button>}
          </div>
          <button className="onboarding-skip" onClick={complete}>Skip setup for now</button>
        </main>
      </div>
    </div>
  );
}
