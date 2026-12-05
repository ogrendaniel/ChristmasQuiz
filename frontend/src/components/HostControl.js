import { useEffect, useState } from 'react';
import { API_URL, fetchAuthAPI } from '../config';
import { ChristmasLobby } from './WaitingRoom';
import './HostControl.css';

function AnswerCard({ player, onSave, disabled }) {
  const [edit, setEdit] = useState(null);
  const points = edit?.points ?? String(player.points_earned);
  const correct = edit?.correct ?? player.is_correct;
  const pointsValue = Number(points);
  const valid = points.trim() !== '' && Number.isSafeInteger(pointsValue);
  const changed = pointsValue !== player.points_earned || correct !== player.is_correct;

  return (
    <li className="host-answer">
      <div className="host-answer-heading">
        <h3>{player.name}</h3>
        <span>{player.has_answered ? player.points_earned + ' pts' : 'Waiting'}</span>
      </div>
      {player.has_answered && (
        <>
          <p className="host-submitted-answer">{player.answer}</p>
          <form className="host-score-form" onSubmit={async event => {
            event.preventDefault();
            if (valid && changed && !disabled && await onSave(player.id, pointsValue, correct)) setEdit(null);
          }}>
            <label>
              <input type="checkbox" checked={correct} disabled={disabled}
                onChange={event => {
                  const isCorrect = event.target.checked;
                  setEdit({ correct: isCorrect, points: String(isCorrect ? 10 : 0) });
                }} />
              Correct
            </label>
            <label>
              Points
              <input type="number" step="1" inputMode="numeric" value={points} required disabled={disabled}
                onChange={event => setEdit({ points: event.target.value, correct })} />
            </label>
            <button type="submit" className="lobby-button" disabled={disabled || !valid || !changed}>Save</button>
          </form>
        </>
      )}
    </li>
  );
}

export default function HostControl({ quizId }) {
  const [selectedDay, setSelectedDay] = useState(null);
  const [round, setRound] = useState(null);
  const [pending, setPending] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const base = API_URL + '/api/quiz/' + quizId;
  const question = round?.question;
  const players = round?.players ?? [];
  const dayIndex = round?.days.indexOf(selectedDay) ?? -1;

  useEffect(() => {
    if (pending) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer;
    const path = base + '/control' + (selectedDay === null ? '' : '?day_number=' + selectedDay);

    async function refresh() {
      try {
        const response = await fetchAuthAPI(path, { signal, cache: 'no-store' });
        if (!response.ok) throw new Error('Could not load host controls.');
        const result = await response.json();
        if (signal.aborted) return;
        setRound(result);
        setSelectedDay(current => current ?? result.question?.day_number ?? null);
        setLoadError('');
      } catch {
        if (!signal.aborted) setLoadError('Could not load host controls. Retrying…');
      } finally {
        if (!signal.aborted) timer = setTimeout(refresh, 1500);
      }
    }

    refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [base, pending, selectedDay]);

  function chooseDay(day) {
    setSelectedDay(day);
    setActionError('');
    setNotice('');
  }

  async function submit(path, method, data, onSuccess, message) {
    if (pending) return false;
    setPending(true);
    setActionError('');
    setNotice('');
    try {
      const response = await fetchAuthAPI(base + path, { method, body: data && JSON.stringify(data) });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result) {
        throw new Error(typeof result?.detail === 'string' ? result.detail : 'Could not save your change.');
      }
      onSuccess(result);
      setNotice(message);
      return true;
    } catch (error) {
      setActionError(error.message);
      return false;
    } finally {
      setPending(false);
    }
  }

  function showDay(day) {
    return submit('/presentation', 'PUT', { day_number: day },
      presentation => setRound(current => ({ ...current, presentation })),
      day === null ? 'Calendar is on the display.' : 'Day ' + day + ' is on the display.');
  }

  function reveal() {
    return submit('/questions/' + selectedDay + '/reveal', 'POST', undefined,
      () => setRound(current => ({
        ...current,
        question: { ...current.question, revealed: true },
        presentation: { ...current.presentation, day_number: selectedDay },
      })),
      'Question revealed.');
  }

  function saveScore(playerId, points, correct) {
    return submit('/player/' + encodeURIComponent(playerId) + '/answer/' + selectedDay, 'PUT',
      { points_earned: points, is_correct: correct },
      result => setRound(current => ({
        ...current,
        players: current.players.map(player => player.id === playerId
          ? { ...player, points_earned: result.points_earned, is_correct: result.is_correct } : player),
      })),
      'Score saved.');
  }

  const isSelectedQuestion = question && question.day_number === selectedDay;
  return (
    <ChristmasLobby>
      <div className="host-console">
        <header className="host-console-header">
          <h1>Host controls</h1>
          <a className="lobby-button" href={'/host/' + quizId} target="_blank" rel="noopener noreferrer">Open display</a>
        </header>
        {loadError && <p className="lobby-error" role="alert">{loadError}</p>}
        {!round && !loadError && <p className="lobby-loading" role="status">Loading the quiz…</p>}
        {round && (
          <>
            <nav className="host-round-nav" aria-label="Choose a question">
              <button className="lobby-button" type="button" disabled={pending || dayIndex < 1}
                onClick={() => chooseDay(round.days[dayIndex - 1])}>Previous</button>
              <select aria-label="Question day" value={selectedDay ?? ''} disabled={pending || !round.days.length}
                onChange={event => chooseDay(Number(event.target.value))}>
                <option value="" disabled>Choose day</option>
                {round.days.map(day => <option key={day} value={day}>Day {day}</option>)}
              </select>
              <button className="lobby-button" type="button" disabled={pending || dayIndex < 0 || dayIndex + 1 >= round.days.length}
                onClick={() => chooseDay(round.days[dayIndex + 1])}>Next</button>
            </nav>
            <section className="lobby-panel host-intro-panel" aria-label="Question controls">
              <h2>{isSelectedQuestion ? 'Day ' + selectedDay : 'Question'}</h2>
              <p>On display: {round.presentation.day_number ? 'Day ' + round.presentation.day_number : 'Calendar'}</p>
              {!round.started && <p>Start the quiz from the waiting room to use the display controls.</p>}
              {isSelectedQuestion ? (
                <>
                  <h3>Host intro</h3>
                  <p className="host-script">{question.intro_text || 'No intro saved for this question.'}</p>
                  <details className="host-key" key={selectedDay} open={question.revealed || undefined}>
                    <summary>Question and answer</summary>
                    <p>{question.question_text}</p>
                    <p><strong>Answer</strong> {question.correct_answer}</p>
                  </details>
                  <div className="host-actions">
                    <button className="lobby-button" type="button" disabled={pending || !round.started}
                      onClick={() => showDay(selectedDay)}>Show door on display</button>
                    <button className="lobby-button lobby-primary" type="button" disabled={pending || !round.started || question.revealed}
                      onClick={reveal}>{question.revealed ? 'Question revealed' : 'Reveal question'}</button>
                    <button className="lobby-button" type="button" disabled={pending || !round.started}
                      onClick={() => showDay(null)}>Show calendar</button>
                  </div>
                </>
              ) : <p>{round.days.length ? 'Loading the question…' : 'Add questions to this quiz to get started.'}</p>}
              {notice && <p role="status">{notice}</p>}
              {actionError && <p className="host-action-error" role="alert">{actionError}</p>}
            </section>
            {isSelectedQuestion && (
              <section className="lobby-panel" aria-label="Player answers">
                <h2>Answers <span>{players.filter(player => player.has_answered).length}/{players.length}</span></h2>
                {players.length ? (
                  <ul className="host-answer-list">
                    {players.map(player => <AnswerCard key={selectedDay + ':' + player.id} player={player}
                      onSave={saveScore} disabled={pending} />)}
                  </ul>
                ) : <p>Waiting for players to join.</p>}
              </section>
            )}
          </>
        )}
      </div>
    </ChristmasLobby>
  );
}
