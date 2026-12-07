import React, { useState, useEffect } from 'react';
import './QuizHistory.css';
import { API_URL, fetchAuthAPI } from '../config';
import QuizDialog from './QuizDialog';
import QuizDeleteDialog from './QuizDeleteDialog';
import QuizPlayerCount from './QuizPlayerCount';

function QuizHistory({ onBack }) {
  const [quizzes, setQuizzes] = useState([]);
  const [selectedQuiz, setSelectedQuiz] = useState(null);
  const [quizResults, setQuizResults] = useState(null);
  const [playerAnswers, setPlayerAnswers] = useState({});
  const [editingAnswer, setEditingAnswer] = useState(null);
  const [tempPoints, setTempPoints] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadingResults, setLoadingResults] = useState(false);
  const [error, setError] = useState('');
  const [selectedPlayerId, setSelectedPlayerId] = useState(null);
  const [loadingPlayerAnswers, setLoadingPlayerAnswers] = useState(false);
  const [savingAnswer, setSavingAnswer] = useState(false);
  const [quizToDelete, setQuizToDelete] = useState(null);
  const selectedPlayer = quizResults?.players.find(player => player.player_id === selectedPlayerId);
  const selectedQuizName = quizzes.find(quiz => quiz.quiz_id === selectedQuiz)?.question_set_name;

  useEffect(() => {
    fetchQuizHistory();
  }, []);

  const fetchQuizHistory = async () => {
    setLoading(true);
    try {
      const response = await fetchAuthAPI(`${API_URL}/api/user/quiz-history`);
      if (response.ok) {
        const data = await response.json();
        setQuizzes(data.quizzes || []);
      } else {
        setError('Failed to load quiz history');
      }
    } catch (err) {
      console.error('Error fetching quiz history:', err);
      setError('Failed to load quiz history');
    } finally {
      setLoading(false);
    }
  };

  const fetchQuizResults = async (quizId) => {
    if (loadingResults) return;
    setLoadingResults(true);
    setError('');
    try {
      const response = await fetchAuthAPI(`${API_URL}/api/quiz/${quizId}/results`);
      if (response.ok) {
        const data = await response.json();
        setQuizResults(data);
        setSelectedQuiz(quizId);
      } else {
        setError('Failed to load quiz results');
      }
    } catch (err) {
      console.error('Error fetching quiz results:', err);
      setError('Failed to load quiz results');
    } finally {
      setLoadingResults(false);
    }
  };

  const formatDate = (dateString) => {
    const date = new Date(dateString);
    return date.toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const closeResults = () => {
    setSelectedQuiz(null);
    setQuizResults(null);
    setPlayerAnswers({});
    setEditingAnswer(null);
  };

  const openPlayerModal = async (player) => {
    setSelectedPlayerId(player.player_id);
    setLoadingPlayerAnswers(true);

    // Fetch answers if not already loaded
    if (!playerAnswers[player.player_id]) {
      try {
        const response = await fetchAuthAPI(`${API_URL}/api/quiz/${selectedQuiz}/player/${player.player_id}/answers`);
        if (response.ok) {
          const data = await response.json();
          setPlayerAnswers(prev => ({ ...prev, [player.player_id]: data.answers || [] }));
        } else {
          const errorData = await response.json().catch(() => ({ detail: 'Unknown error' }));
          console.error('Error response:', response.status, errorData);
          setError(`Failed to load player answers: ${errorData.detail || response.statusText}`);
        }
      } catch (err) {
        console.error('Error fetching player answers:', err);
        setError('Failed to load player answers: ' + err.message);
      }
    }
    setLoadingPlayerAnswers(false);
  };

  const closePlayerModal = () => {
    setSelectedPlayerId(null);
    setEditingAnswer(null);
    setTempPoints('');
    setError('');
  };

  const startEditingAnswer = (playerId, dayNumber, currentPoints) => {
    setEditingAnswer(`${playerId}-${dayNumber}`);
    setTempPoints(currentPoints.toString());
  };

  const cancelEditingAnswer = () => {
    setEditingAnswer(null);
    setTempPoints('');
  };

  const saveAnswerPoints = async (playerId, dayNumber, currentlyCorrect) => {
    if (savingAnswer) return;
    const newPoints = parseInt(tempPoints);
    if (isNaN(newPoints) || newPoints < 0) {
      setError('Please enter valid points');
      return;
    }

    setSavingAnswer(true);
    setError('');
    try {
      const response = await fetchAuthAPI(
        `${API_URL}/api/quiz/${selectedQuiz}/player/${playerId}/answer/${dayNumber}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ 
            is_correct: newPoints > 0,
            points_earned: newPoints 
          })
        }
      );

      if (response.ok) {
        const data = await response.json();
        
        // Update player answers
        setPlayerAnswers(prev => ({
          ...prev,
          [playerId]: prev[playerId].map(ans =>
            ans.day_number === dayNumber 
              ? { ...ans, is_correct: data.is_correct, points_earned: data.points_earned }
              : ans
          )
        }));

        const players = quizResults.players.map(player => {
          if (player.player_id !== playerId) return player;
          return {
            ...player,
            score: player.score + data.points_difference,
            correct_answers: player.correct_answers + Number(data.is_correct) - Number(currentlyCorrect)
          };
        }).sort((a, b) => b.score - a.score);
        setQuizResults(prev => ({ ...prev, players }));
        setQuizzes(prev => prev.map(quiz => quiz.quiz_id === selectedQuiz
          ? { ...quiz, top_score: players[0].score }
          : quiz));

        setEditingAnswer(null);
        setTempPoints('');
      } else {
        setError('Failed to update answer');
      }
    } catch (err) {
      console.error('Error updating answer:', err);
      setError('Failed to update answer');
    } finally {
      setSavingAnswer(false);
    }
  };

  return (
    <main className="quiz-history-page">
      <div className="history-container">
        <header className="history-header">
          <button type="button" className="history-back" onClick={onBack}>← Dashboard</button>
          <h1>Quiz History</h1>
        </header>

        {error && !selectedPlayer && (
          <div className="history-error" role="alert">
            {error}
            <button type="button" onClick={() => setError('')} aria-label="Dismiss error">×</button>
          </div>
        )}

        {loading ? (
          <p className="history-empty" role="status">Loading quiz history…</p>
        ) : quizzes.length === 0 ? (
          <p className="history-empty">Your hosted quizzes will appear here.</p>
        ) : (
          <ul className="history-list" aria-label="Hosted quizzes">
            {quizzes.map(quiz => {
              const finished = quiz.completed || quiz.all_completed;
              return (
                <li key={quiz.quiz_id} className="history-item">
                  <div className="history-item-info">
                    <div className="history-item-title">
                      <h2>{quiz.question_set_name || 'Standard questions'}</h2>
                      <span className="history-status" data-started={quiz.started}>
                        {finished ? 'Finished' : quiz.started ? 'Started' : 'Waiting'}
                      </span>
                    </div>
                    <time className="history-date" dateTime={quiz.created_at}>{formatDate(quiz.created_at)}</time>
                    <span className="history-code">Code {quiz.quiz_id}</span>
                  </div>
                  <dl className="history-stats">
                    <div>
                      <dt>Players</dt>
                      <dd><QuizPlayerCount count={quiz.player_count} names={quiz.player_names} countOnly /></dd>
                    </div>
                    <div><dt>Top score</dt><dd>{quiz.top_score} pts</dd></div>
                  </dl>
                  <div className="history-actions">
                    {quiz.player_count > 0 && (
                      <button type="button" className="quiz-action quiz-action-primary"
                        disabled={loadingResults} onClick={() => fetchQuizResults(quiz.quiz_id)}>View results</button>
                    )}
                    <a className="quiz-action" href={`/host/${quiz.quiz_id}`}>
                      {quiz.started ? 'Display' : 'Waiting room'}
                    </a>
                    <button type="button" className="history-delete" onClick={() => setQuizToDelete(quiz)}>Delete</button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {selectedQuiz && quizResults && (
          <QuizDialog className="history-results" titleId="history-results-title" onDismiss={closeResults}>
            <header className="quiz-dialog-header history-dialog-header">
              <div>
                <h2 id="history-results-title">Quiz results</h2>
                <p>{selectedQuizName || 'Standard questions'}</p>
              </div>
              <button type="button" className="history-close" onClick={closeResults} aria-label="Close results">×</button>
            </header>
            <div className="quiz-dialog-body">
              <dl className="history-stats history-results-stats">
                <div><dt>Players</dt><dd>{quizResults.players.length}</dd></div>
                <div><dt>Average score</dt><dd>
                  {quizResults.players.length > 0
                    ? Math.round(quizResults.players.reduce((sum, player) => sum + player.score, 0) / quizResults.players.length)
                    : 0} pts
                </dd></div>
              </dl>
              <h3 className="history-section-title">Player rankings</h3>
              <ol className="history-ranking">
                {quizResults.players.map((player, index) => (
                  <li key={player.player_id}>
                    <button type="button" className="history-player" onClick={() => openPlayerModal(player)}>
                      <span className="history-rank">#{index + 1}</span>
                      <span className="history-player-info">
                        <strong>{player.username}</strong>
                        <small>{player.correct_answers}/{player.questions_answered} correct</small>
                      </span>
                      <strong>{player.score} pts</strong>
                      <span className="history-player-arrow" aria-hidden="true">→</span>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          </QuizDialog>
        )}

        {selectedPlayer && (
          <QuizDialog className="history-player-dialog" titleId="history-player-title"
            busy={savingAnswer} onDismiss={closePlayerModal}>
            <header className="quiz-dialog-header history-dialog-header">
              <div>
                <h2 id="history-player-title">{selectedPlayer.username}’s answers</h2>
                <p>{selectedPlayer.score} pts · {selectedPlayer.correct_answers}/{selectedPlayer.questions_answered} correct</p>
              </div>
              <button type="button" className="history-close" onClick={closePlayerModal}
                disabled={savingAnswer} aria-label="Close answers">×</button>
            </header>
            <div className="quiz-dialog-body">
              {error && <p className="quiz-dialog-error" role="alert">{error}</p>}
              {loadingPlayerAnswers ? (
                <p role="status">Loading answers…</p>
              ) : playerAnswers[selectedPlayerId]?.length ? (
                <ul className="history-answers">
                  {playerAnswers[selectedPlayerId].map(answer => (
                    <li key={answer.day_number} className="history-answer">
                      <header>
                        <h3>Day {answer.day_number}</h3>
                        <span className="history-answer-status" data-correct={answer.is_correct}>
                          {answer.is_correct ? 'Correct' : 'Incorrect'}
                        </span>
                      </header>
                      <p className="history-question">{answer.question_text}</p>
                      <dl>
                        <dt>Player’s answer</dt><dd>{answer.player_answer}</dd>
                        {!answer.is_correct && <><dt>Correct answer</dt><dd>{answer.correct_answer}</dd></>}
                        {answer.ai_verified && (
                          <><dt>AI verified ({answer.ai_confidence}% confidence)</dt><dd>{answer.ai_reasoning}</dd></>
                        )}
                      </dl>
                      <div className="history-answer-points">
                        {editingAnswer === `${selectedPlayerId}-${answer.day_number}` ? (
                          <form onSubmit={event => {
                            event.preventDefault();
                            saveAnswerPoints(selectedPlayerId, answer.day_number, answer.is_correct);
                          }}>
                            <label htmlFor="history-points">Points</label>
                            <input id="history-points" type="number" value={tempPoints}
                              onChange={event => setTempPoints(event.target.value)} min="0"
                              disabled={savingAnswer} autoFocus />
                            <button type="submit" className="quiz-action quiz-action-primary" disabled={savingAnswer}>
                              {savingAnswer ? 'Saving…' : 'Save'}
                            </button>
                            <button type="button" className="quiz-action" onClick={cancelEditingAnswer}
                              disabled={savingAnswer}>Cancel</button>
                          </form>
                        ) : (
                          <>
                            <strong>{answer.points_earned} pts</strong>
                            <button type="button" className="quiz-action" disabled={savingAnswer}
                              onClick={() => startEditingAnswer(selectedPlayerId, answer.day_number, answer.points_earned)}>
                              Edit points
                            </button>
                          </>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : !error && (
                <p>No answers submitted yet.</p>
              )}
            </div>
          </QuizDialog>
        )}

        {quizToDelete && (
          <QuizDeleteDialog quiz={quizToDelete} onDismiss={() => setQuizToDelete(null)} onDeleted={quizId => {
            setQuizzes(items => items.filter(quiz => quiz.quiz_id !== quizId));
            setQuizToDelete(null);
          }} />
        )}
      </div>
    </main>
  );
}

export default QuizHistory;
