import {
  ArrowLeft,
  ArrowRight,
  AudioLines,
  CalendarDays,
  Check,
  Mail,
  Mic,
  Play,
  RotateCcw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import {
  getCompletedStepSet,
  getGuideById,
  getGuideProgressSummary,
  getNextIncompleteGuide,
  getOverallGuidesProgress,
  GUIDES,
  type GuideDefinition,
  type GuideIconName,
  type GuideTryItAction,
} from "../../../shared/guides";
import { useApp } from "../state/AppContext";
import { useGuideProgress } from "../guides/GuideProgressContext";

function GuideIcon({ name, size = 22 }: { name: GuideIconName; size?: number }) {
  switch (name) {
    case "mic":
      return <Mic size={size} aria-hidden="true" />;
    case "mail":
      return <Mail size={size} aria-hidden="true" />;
    case "calendar":
      return <CalendarDays size={size} aria-hidden="true" />;
    case "sparkles":
      return <Sparkles size={size} aria-hidden="true" />;
    case "shield":
      return <ShieldCheck size={size} aria-hidden="true" />;
  }
}

function ProgressRing({ completed, total }: { completed: number; total: number }) {
  const radius = 11;
  const circumference = 2 * Math.PI * radius;
  const ratio = total > 0 ? Math.min(1, Math.max(0, completed / total)) : 0;
  const strokeDashoffset = circumference * (1 - ratio);
  return (
    <svg
      className="guide-progress-ring"
      width="28"
      height="28"
      viewBox="0 0 28 28"
      aria-hidden="true"
    >
      <circle className="guide-progress-ring-track" cx="14" cy="14" r={radius} />
      <circle
        className="guide-progress-ring-fill"
        cx="14"
        cy="14"
        r={radius}
        strokeDasharray={circumference}
        strokeDashoffset={strokeDashoffset}
      />
    </svg>
  );
}

export function GuidesPage() {
  const { guideId } = useParams();
  const navigate = useNavigate();
  const { state } = useApp();
  const { progress, toggleStep, resetGuide, triggerTryIt } = useGuideProgress();

  const overall = getOverallGuidesProgress(progress);
  const nextIncomplete = getNextIncompleteGuide(progress);
  const activeGuide = guideId ? getGuideById(guideId) : undefined;
  const activeIndex = activeGuide ? GUIDES.findIndex((item) => item.id === activeGuide.id) : -1;
  const prevGuide: GuideDefinition | undefined = activeIndex > 0 ? GUIDES[activeIndex - 1] : undefined;
  const nextGuide: GuideDefinition | undefined =
    activeIndex >= 0 && activeIndex < GUIDES.length - 1 ? GUIDES[activeIndex + 1] : undefined;

  function resolveTryItRoute(action: GuideTryItAction): string {
    if (action.route !== "/meetings") return action.route;
    if (action.highlightTarget === "meeting-start") return "/meetings";
    const summarizedMeeting = state.meetings.find((meeting) => Boolean(meeting.summary));
    const latestMeeting = summarizedMeeting ?? state.meetings[0];
    return latestMeeting ? `/meetings/${latestMeeting.id}` : "/meetings";
  }

  function tryVoiceCapture() {
    triggerTryIt({
      label: "Try a voice capture",
      route: "/",
      highlightTarget: "voice-studio",
      toastHint: "Voice Studio is focused — click Start capture or hold Ctrl+Shift when ready.",
    });
  }

  if (guideId && !activeGuide) {
    return (
      <div className="page-content">
        <div className="empty-state card">
          <h3>Guide not found</h3>
          <p>Return to the Guides overview to pick a lesson.</p>
          <button type="button" className="button button-primary" onClick={() => navigate("/tutorials")}>
            <ArrowLeft size={15} /> All guides
          </button>
        </div>
      </div>
    );
  }

  if (activeGuide) {
    const completedSet = getCompletedStepSet(activeGuide.id, progress);
    const summary = getGuideProgressSummary(activeGuide, progress);

    return (
      <div className="page-content guides-page">
        <div className="guide-detail-topbar">
          <button
            type="button"
            className="back-link"
            onClick={() => navigate("/tutorials")}
          >
            <ArrowLeft size={15} /> All guides
          </button>
          <div className="guide-detail-meta-actions">
            <span className={`guide-status-pill${summary.isCompleted ? " completed" : ""}`}>
              {summary.isCompleted ? (
                <>
                  <Check size={13} /> Completed
                </>
              ) : (
                `${summary.completedCount}/${summary.totalCount} steps`
              )}
            </span>
            <button
              type="button"
              className="button button-secondary button-small"
              onClick={() => void resetGuide(activeGuide.id)}
              disabled={summary.completedCount === 0}
            >
              <RotateCcw size={14} /> Reset guide
            </button>
          </div>
        </div>

        <section className="guide-detail-header card" aria-labelledby="guide-detail-title">
          <div className={`guide-detail-badge ${activeGuide.tone}`}>
            <GuideIcon name={activeGuide.icon} size={22} />
          </div>
          <div className="guide-detail-copy">
            <span className="eyebrow">{activeGuide.timeLabel} GUIDE</span>
            <h1 id="guide-detail-title">{activeGuide.title}</h1>
            <p>{activeGuide.summary}</p>
          </div>
          <ProgressRing completed={summary.completedCount} total={summary.totalCount} />
        </section>

        <ol className="guide-step-list" aria-label="Guide steps">
          {activeGuide.steps.map((step, index) => {
            const done = completedSet.has(step.id);
            return (
              <li
                key={step.id}
                className={`guide-step-card card${done ? " is-done" : ""}`}
                data-testid={`guide-step-${step.id}`}
              >
                <div className="guide-step-main">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={done}
                    aria-label={`Mark "${step.title}" complete`}
                    className={`guide-step-check${done ? " checked" : ""}`}
                    onClick={() => void toggleStep(activeGuide.id, step.id, !done)}
                  >
                    {done ? <Check size={14} /> : <span>{index + 1}</span>}
                  </button>
                  <div className="guide-step-copy">
                    <div className="guide-step-title-row">
                      <h2>{step.title}</h2>
                      {done && <span className="guide-step-done-label">Completed</span>}
                    </div>
                    <p>{step.description}</p>
                  </div>
                </div>
                {step.tryIt && (
                  <div className="guide-step-actions">
                    <button
                      type="button"
                      className="button button-secondary button-small"
                      onClick={() => triggerTryIt(step.tryIt!, resolveTryItRoute(step.tryIt!))}
                    >
                      <Play size={13} /> {step.tryIt.label}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ol>

        <nav className="guide-detail-pager" aria-label="Guide navigation">
          {prevGuide ? (
            <button
              type="button"
              className="button button-secondary"
              onClick={() => navigate(`/tutorials/${prevGuide.id}`)}
            >
              <ArrowLeft size={15} /> Previous: {prevGuide.title}
            </button>
          ) : (
            <span />
          )}
          {nextGuide ? (
            <button
              type="button"
              className="button button-primary"
              onClick={() => navigate(`/tutorials/${nextGuide.id}`)}
            >
              Next: {nextGuide.title} <ArrowRight size={15} />
            </button>
          ) : (
            <button
              type="button"
              className="button button-primary"
              onClick={() => navigate("/tutorials")}
            >
              Back to all guides <ArrowRight size={15} />
            </button>
          )}
        </nav>
      </div>
    );
  }

  return (
    <div className="page-content guides-page">
      <div className="page-intro">
        <div>
          <span className="eyebrow">PRACTICAL ONBOARDING</span>
          <h1>Guides for the curious.</h1>
          <p>Short, hands-on walkthroughs built around Voxly’s real dictation, email, meeting, and privacy controls.</p>
        </div>
      </div>

      <section className="tutorial-hero" aria-label="Guides progress">
        <span className="tutorial-orbit"><AudioLines size={29} aria-hidden="true" /></span>
        <div className="tutorial-hero-copy">
          <div className="tutorial-hero-progress" data-testid="guides-hero-progress">
            {overall.completedGuides} of {overall.totalGuides} guides complete
          </div>
          <h2>
            {overall.completedGuides === overall.totalGuides
              ? "Every guide complete."
              : "Start with a single thought."}
          </h2>
          <p>
            Open Voice Studio, choose dictation, or follow each walkthrough to learn shortcuts, local contacts, meeting summaries, and Gmail drafts.
          </p>
          <div className="tutorial-hero-actions">
            <button
              type="button"
              className="button button-light"
              onClick={() => navigate(`/tutorials/${nextIncomplete.id}`)}
            >
              Continue <ArrowRight size={15} />
            </button>
            <button
              type="button"
              className="button button-secondary"
              onClick={tryVoiceCapture}
            >
              Try a voice capture <ArrowRight size={15} />
            </button>
          </div>
        </div>
      </section>

      <div className="tutorial-grid" role="list" aria-label="Interactive guides">
        {GUIDES.map((guide) => {
          const summary = getGuideProgressSummary(guide, progress);
          return (
            <button
              type="button"
              role="listitem"
              className={`tutorial-card card${summary.isCompleted ? " is-completed" : ""}`}
              key={guide.id}
              data-guide-id={guide.id}
              onClick={() => navigate(`/tutorials/${guide.id}`)}
            >
              <div className={`tutorial-card-art ${guide.tone}`}>
                <GuideIcon name={guide.icon} size={24} />
                <span className="tutorial-card-time">{guide.timeLabel}</span>
              </div>
              <div className="tutorial-card-copy">
                <div className="tutorial-card-meta-row">
                  <h3>{guide.title}</h3>
                  <ProgressRing completed={summary.completedCount} total={summary.totalCount} />
                </div>
                <p>{guide.summary}</p>
                <div className="tutorial-card-footer">
                  <span className={`tutorial-step-count${summary.isCompleted ? " completed" : ""}`}>
                    {summary.isCompleted ? (
                      <>
                        <Check size={13} /> Completed
                      </>
                    ) : (
                      `${summary.completedCount}/${summary.totalCount} steps`
                    )}
                  </span>
                  <span className="tutorial-link">
                    Explore guide <ArrowRight size={14} />
                  </span>
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

