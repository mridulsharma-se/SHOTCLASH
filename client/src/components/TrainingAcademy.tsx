import { useState } from "react";
import type { AcademyProgress } from "../training/TrainingAcademySession.js";
import {
  getLessonObjectivePreview,
  getTrainingLesson,
  TRAINING_DIFFICULTIES,
  TRAINING_LESSONS
} from "../training/TrainingAcademySession.js";
import type {
  TrainingDifficulty,
  TrainingLessonId,
  TrainingLessonSnapshot
} from "../training/academyTypes.js";

interface TrainingAcademyProps {
  progress: AcademyProgress;
  initialDifficulty: TrainingDifficulty;
  error?: string;
  onBack: () => void;
  onStart: (lessonId: TrainingLessonId, difficulty: TrainingDifficulty) => void;
}

export function TrainingAcademy({
  progress,
  initialDifficulty,
  error,
  onBack,
  onStart
}: TrainingAcademyProps) {
  const [difficulty, setDifficulty] = useState<TrainingDifficulty>(initialDifficulty);
  const [selectedLessonId, setSelectedLessonId] = useState<TrainingLessonId>("movement-basics");
  const selectedLesson = getTrainingLesson(selectedLessonId);
  const completed = TRAINING_LESSONS.filter((lesson) => progress[lesson.id].completed).length;
  const completionPercent = Math.round(completed / TRAINING_LESSONS.length * 100);
  const objectives = getLessonObjectivePreview(selectedLessonId, difficulty);
  const record = progress[selectedLessonId];

  return (
    <main className="academy-screen">
      <div className="academy-grid" />
      <header className="academy-header">
        <button className="academy-back" onClick={onBack}>← MAIN MENU</button>
        <div className="academy-wordmark"><span className="brand-mark">SC</span><span>SHOTCLASH <b>TRAINING ACADEMY</b></span></div>
        <span className="academy-header-tag">FIELD TRAINING / 001</span>
      </header>
      {error && <div className="academy-error" role="alert">{error}</div>}

      <section className="academy-intro">
        <div>
          <span className="eyebrow"><span /> OPERATOR DEVELOPMENT PROGRAM</span>
          <h1>TRAINING <em>ACADEMY.</em></h1>
          <p>Build the fundamentals. Measure your performance. Take them into the arena.</p>
        </div>
        <div className="academy-progress-card">
          <div className="academy-progress-heading"><span>PROGRAM COMPLETION</span><b>{completed.toString().padStart(2, "0")} / 10</b></div>
          <div className="academy-progress-track"><i style={{ width: completionPercent + "%" }} /></div>
          <div className="academy-progress-foot"><span>{completionPercent}% COMPLETE</span><span>{10 - completed} LESSONS REMAINING</span></div>
        </div>
      </section>

      <section className="academy-overview">
        <div><span>LESSONS COMPLETED</span><b>{completed}<small> / 10</small></b></div>
        <div><span>TOTAL ATTEMPTS</span><b>{TRAINING_LESSONS.reduce((sum, lesson) => sum + progress[lesson.id].attempts, 0)}</b></div>
        <div><span>LESSON TRACK</span><b>10 <small>DRILLS</small></b></div>
        <div><span>DIFFICULTY</span><b>{TRAINING_DIFFICULTIES[difficulty].label}</b></div>
      </section>

      <section className="academy-workspace">
        <div className="academy-curriculum">
          <div className="academy-section-heading"><div><span className="eyebrow">THE CURRICULUM</span><h2>SELECT A LESSON</h2></div><span>01 — 10</span></div>
          <div className="academy-difficulty">
            <span>TRAINING LEVEL</span>
            <div role="group" aria-label="Training difficulty">
              {(["rookie", "veteran", "elite"] as const).map((level) => (
                <button
                  key={level}
                  className={difficulty === level ? "selected" : ""}
                  aria-pressed={difficulty === level}
                  onClick={() => setDifficulty(level)}
                >
                  {TRAINING_DIFFICULTIES[level].label}
                </button>
              ))}
            </div>
            <small>{TRAINING_DIFFICULTIES[difficulty].description}</small>
          </div>
          <div className="academy-lesson-list">
            {TRAINING_LESSONS.map((lesson) => {
              const lessonRecord = progress[lesson.id];
              const isSelected = selectedLessonId === lesson.id;
              return (
                <button
                  className={"academy-lesson-row" + (isSelected ? " selected" : "") + (lessonRecord.completed ? " completed" : "")}
                  key={lesson.id}
                  onClick={() => setSelectedLessonId(lesson.id)}
                  aria-pressed={isSelected}
                >
                  <span className="academy-lesson-number">{lesson.number.toString().padStart(2, "0")}</span>
                  <span className="academy-lesson-copy"><b>{lesson.title}</b><small>{lesson.category} · {lesson.duration}</small></span>
                  <span className="academy-lesson-status">{lessonRecord.completed ? "CLEARED" : lessonRecord.attempts > 0 ? "IN PROGRESS" : "NOT STARTED"}</span>
                  <span className="academy-lesson-chevron">›</span>
                </button>
              );
            })}
          </div>
        </div>

        <aside className="academy-lesson-detail">
          <div className="academy-detail-top"><span>LESSON {selectedLesson.number.toString().padStart(2, "0")} / 10</span><span>{selectedLesson.category}</span></div>
          <div className="academy-detail-art"><span className="academy-detail-index">{selectedLesson.number.toString().padStart(2, "0")}</span><span className="academy-detail-crosshair">+</span><span className="academy-detail-mode">{selectedLesson.mode === "bots" ? "AI COMBAT RANGE" : "LIVE TRAINING RANGE"}</span></div>
          <div className="academy-detail-content">
            <h2>{selectedLesson.title}</h2>
            <p>{selectedLesson.description}</p>
            <div className="academy-instruction"><span>FIELD INSTRUCTION</span><p>{selectedLesson.instruction}</p></div>
            <div className="academy-objective-preview">
              <div className="academy-detail-label">COMPLETION OBJECTIVES</div>
              {objectives.map((objective, index) => (
                <div className="academy-preview-objective" key={objective.label}>
                  <span>{(index + 1).toString().padStart(2, "0")}</span><b>{objective.label}</b><strong>{objective.target}</strong>
                </div>
              ))}
            </div>
            <div className="academy-tips">
              <span>OPERATOR NOTES</span>
              {selectedLesson.tips.map((tip) => <p key={tip}>— {tip}</p>)}
            </div>
            <div className="academy-record">
              <div><span>ATTEMPTS</span><b>{record.attempts}</b></div>
              <div><span>BEST ACCURACY</span><b>{record.bestAccuracy}%</b></div>
              <div><span>BEST REACTION</span><b>{record.bestReactionMs === null ? "—" : record.bestReactionMs + " ms"}</b></div>
            </div>
            <button className="academy-start-button" onClick={() => onStart(selectedLessonId, difficulty)}>
              <span>{record.completed ? "REPEAT LESSON" : "START LESSON"}</span><b>→</b>
            </button>
          </div>
        </aside>
      </section>
      <footer className="academy-footer"><span>SHOTCLASH FIELD TRAINING</span><span>PROGRESS SAVES LOCALLY ON THIS DEVICE</span><span>MOVE · AIM · ADAPT</span></footer>
    </main>
  );
}

interface TrainingLessonHUDProps {
  lessonId: TrainingLessonId;
  snapshot: TrainingLessonSnapshot;
  onRepeat: () => void;
  onBack: () => void;
  onNext: () => void;
  hasNext: boolean;
}

export function TrainingLessonHUD({
  lessonId,
  snapshot,
  onRepeat,
  onBack,
  onNext,
  hasNext
}: TrainingLessonHUDProps) {
  const lesson = getTrainingLesson(lessonId);
  return (
    <>
      <aside className="academy-hud">
        <div className="academy-hud-top"><span>TRAINING ACADEMY</span><b>LESSON {lesson.number.toString().padStart(2, "0")} / 10</b></div>
        <h2>{lesson.title}</h2>
        <p>{lesson.instruction}</p>
        <div className="academy-hud-progress"><span>OBJECTIVES</span><b>{snapshot.progressPercent}%</b></div>
        <div className="academy-hud-track"><i style={{ width: snapshot.progressPercent + "%" }} /></div>
        <div className="academy-hud-objectives">
          {snapshot.objectives.map((objective) => (
            <div className={"academy-hud-objective" + (objective.complete ? " complete" : "")} key={objective.id}>
              <span className="academy-objective-check">{objective.complete ? "✓" : "·"}</span>
              <span className="academy-objective-copy"><b>{objective.label}</b><small>{objective.displayValue} / {objective.displayTarget}</small></span>
              <span className="academy-objective-bar"><i style={{ width: objective.progress + "%" }} /></span>
            </div>
          ))}
        </div>
        <div className="academy-hud-metrics">
          <div><span>ACCURACY</span><b>{snapshot.accuracy}%</b></div>
          <div><span>REACTION</span><b>{snapshot.averageReactionMs === null ? "—" : snapshot.averageReactionMs + " ms"}</b></div>
        </div>
        <button className="academy-hud-exit" onClick={onBack}>EXIT LESSON</button>
      </aside>

      {snapshot.completed && (
        <div className="academy-complete-overlay">
          <section className="academy-complete-panel" role="dialog" aria-modal="true" aria-labelledby="academy-complete-title">
            <span className="eyebrow"><span /> TRAINING EVALUATION</span>
            <div className="academy-complete-stamp">✓</div>
            <h2 id="academy-complete-title">LESSON CLEARED.</h2>
            <p>{lesson.title} · {snapshot.difficulty.toUpperCase()} LEVEL</p>
            <div className="academy-complete-metrics">
              <div><span>ACCURACY</span><b>{snapshot.accuracy}%</b></div>
              <div><span>AVG REACTION</span><b>{snapshot.averageReactionMs === null ? "—" : snapshot.averageReactionMs + " ms"}</b></div>
              <div><span>TIME</span><b>{Math.max(1, Math.round(snapshot.durationMs / 1000))} s</b></div>
            </div>
            <div className="academy-complete-actions">
              <button className="academy-start-button" onClick={onRepeat}><span>REPEAT LESSON</span><b>↻</b></button>
              {hasNext && <button className="academy-next-button" onClick={onNext}>NEXT LESSON →</button>}
              <button className="academy-return-button" onClick={onBack}>RETURN TO ACADEMY</button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}