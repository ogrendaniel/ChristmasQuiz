import React, { useCallback, useEffect, useRef, useState } from 'react';
import './QuizPage.css';
import DoorPreview from './DoorPreview';
import QuestionPage from './QuestionPage';
import { API_URL, fetchAPI } from '../config';

const calendarDays = [
  17, 4, 21, 8, 13, 2,
  11, 1, 19, 6, 23, 15,
  7, 16, 3, 22, 10, 5,
  20, 12, 18, 24, 9, 14,
];

function QuizPage({ quizData, playerData, isHost }) {
  const [openingDay, setOpeningDay] = useState(null);
  const [selection, setSelection] = useState(null);
  const [answeredQuestions, setAnsweredQuestions] = useState([]);
  const [{ leaderboard, completedDays }, setCalendar] = useState({ leaderboard: [], completedDays: {} });
  const [lockedDay, setLockedDay] = useState(null);
  const lockedDialog = useRef(null);
  const lastOpenedDay = useRef(null);
  const answeredRequest = useRef(null);
  const calendarRequest = useRef(null);
  const quizId = quizData?.quiz_id || playerData?.quiz_id;
  const playerId = playerData?.player_id || playerData?.id;

  const refreshAnsweredQuestions = useCallback(async () => {
    if (isHost || !playerId || !quizId) return;

    answeredRequest.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    answeredRequest.current = controller;

    try {
      const response = await fetchAPI(`${API_URL}/api/player/${playerId}/quiz/${quizId}/answered`, { signal });
      if (response.ok) {
        const data = await response.json();
        if (!signal.aborted) setAnsweredQuestions(data.answered_questions.map(question => question.day));
      }
    } catch (error) {
      if (!signal.aborted) console.error('Error fetching answered questions:', error);
    }
  }, [isHost, playerId, quizId]);

  const refreshCalendar = useCallback(async () => {
    if (!quizId) return;

    calendarRequest.current?.abort();
    const controller = new AbortController();
    const { signal } = controller;
    calendarRequest.current = controller;

    try {
      const response = await fetchAPI(`${API_URL}/api/quiz/${quizId}/leaderboard`, { signal, cache: 'no-store' });
      if (response.ok) {
        const data = await response.json();
        if (!signal.aborted) {
          setCalendar({ leaderboard: data.leaderboard, completedDays: data.completed_days ?? {} });
        }
      }
    } catch (error) {
      if (!signal.aborted) console.error('Error fetching calendar:', error);
    }
  }, [quizId]);

  useEffect(() => {
    refreshAnsweredQuestions();
    return () => answeredRequest.current?.abort();
  }, [refreshAnsweredQuestions]);

  useEffect(() => {
    refreshCalendar();
    const interval = setInterval(refreshCalendar, 5000);
    return () => {
      clearInterval(interval);
      calendarRequest.current?.abort();
    };
  }, [refreshCalendar]);

  useEffect(() => {
    if (lockedDay !== null) lockedDialog.current?.showModal();
  }, [lockedDay]);

  const openDay = (day, status) => {
    setOpeningDay(null);
    if (status === 'answered' || status === 'locked') return;
    lastOpenedDay.current = day;
    setSelection({ day, mediaOnly: status === 'media' });
  };

  const handleDoorClick = (day, status) => {
    if (openingDay !== null || status === 'answered') return;

    if (status === 'locked') {
      setLockedDay(day);
      return;
    }

    if (status === 'media' || status === 'review' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      openDay(day, status);
    } else {
      setOpeningDay(day);
    }
  };

  const handleBackToCalendar = (answered = false) => {
    if (answered) {
      setAnsweredQuestions(days => days.includes(selection.day) ? days : [...days, selection.day]);
    }
    setSelection(null);
    refreshAnsweredQuestions();
    refreshCalendar();
  };

  const getDoorStatus = (day) => {
    const completed = completedDays[day];
    if (completed) {
      if (completed.image_url || completed.has_video) return 'media';
      return isHost ? 'review' : 'answered';
    }
    if (isHost) return 'available';
    if (answeredQuestions.includes(day)) return 'answered';
    const previousDayAnswered = answeredQuestions.includes(day - 1) || completedDays[day - 1];
    return day === 1 || previousDayAnswered ? 'next' : 'locked';
  };

  if (selection) {
    return (
      <QuestionPage
        dayNumber={selection.day}
        quizData={quizData}
        playerData={playerData}
        isHost={isHost}
        mediaOnly={selection.mediaOnly}
        onBack={handleBackToCalendar}
      />
    );
  }

  return (
    <main className="advent-calendar">
      <div className="calendar-shell">
        <header className="calendar-heading">
          <h1>
            <span aria-hidden="true">✦</span>
            Advent Calendar
            <span aria-hidden="true">✦</span>
          </h1>

          {leaderboard.length > 0 && (
            <details className="calendar-leaderboard">
              <summary>Leaderboard</summary>
              <ol aria-label="Leaderboard">
                {leaderboard.map(entry => (
                  <li key={entry.player_id} className={entry.player_id === playerId ? 'current-player' : undefined}>
                    <span className="calendar-rank">{entry.rank}</span>
                    <span className="calendar-player">{entry.username}</span>
                    <span className="calendar-score">{entry.score} pts</span>
                  </li>
                ))}
              </ol>
            </details>
          )}
        </header>

        <div className="advent-board" aria-label="Advent doors" role="group">
          {calendarDays.map(day => {
            const status = getDoorStatus(day);
            const isAnswered = status === 'answered';
            const isLocked = status === 'locked';
            const isOpening = openingDay === day;
            const preview = status === 'media' ? completedDays[day] : null;
            let label = `Open day ${day}`;
            if (isAnswered) label = `Day ${day}, completed`;
            if (isLocked) label = `Day ${day}, locked`;
            if (status === 'review') label = `Review day ${day}`;
            if (preview) label = preview.has_video ? `Play video for day ${day}` : `View photos for day ${day}`;

            return (
              <button
                key={day}
                type="button"
                className="advent-door"
                data-status={status}
                data-opening={isOpening}
                aria-label={label}
                aria-disabled={isAnswered || openingDay !== null}
                autoFocus={lastOpenedDay.current === day}
                onClick={() => handleDoorClick(day, status)}
              >
                {preview && !isOpening ? (
                  <DoorPreview day={day} imageUrl={preview.image_url} hasVideo={preview.has_video} />
                ) : (
                  <>
                    <span className="door-well" aria-hidden="true">
                      {isAnswered || status === 'review' ? (
                        <>
                          <span className="door-number">{day}</span>
                          <span className="door-check">✓</span>
                        </>
                      ) : (
                        <span className="door-spark">✦</span>
                      )}
                    </span>
                    <span className="door-hinge" aria-hidden="true" />
                    <span
                      className="door-leaf"
                      aria-hidden="true"
                      onAnimationEnd={isOpening ? () => openDay(day, status) : undefined}
                    >
                      <span className="door-number">{day}</span>
                      <span className={isLocked ? 'door-lock' : 'door-knob'} />
                    </span>
                  </>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <dialog
        ref={lockedDialog}
        className="calendar-lock-dialog"
        aria-labelledby="calendar-lock-message"
        onClose={() => setLockedDay(null)}
      >
        <p id="calendar-lock-message">{lockedDay && `Finish day ${lockedDay - 1} to open day ${lockedDay}.`}</p>
        <form method="dialog">
          <button type="submit">OK</button>
        </form>
      </dialog>
    </main>
  );
}

export default QuizPage;
