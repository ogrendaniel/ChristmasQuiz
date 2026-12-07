import React, { useState, useEffect } from 'react';
import './DashboardPage.css';
import { API_URL, fetchAuthAPI } from '../config';
import QuizCreateReview from './QuizCreateReview';
import QuizDeleteDialog from './QuizDeleteDialog';
import QuizPlayerCount from './QuizPlayerCount';

function DashboardPage({ userData, onCreateQuiz, onNavigateToQuestions, onNavigateToHistory, onLogout }) {
  const [questionSets, setQuestionSets] = useState([]);
  const [selectedQuestionSet, setSelectedQuestionSet] = useState('standard');
  const [recentQuizzes, setRecentQuizzes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [reviewSet, setReviewSet] = useState(null);
  const [quizToDelete, setQuizToDelete] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    fetchDashboardData();
  }, []);

  const fetchDashboardData = async () => {
    setLoading(true);
    try {
      // Fetch user's question sets
      const setsResponse = await fetchAuthAPI(`${API_URL}/api/question-sets`);
      if (setsResponse.ok) {
        const setsData = await setsResponse.json();
        const sets = setsData.question_sets || [];
        setQuestionSets(sets);
        
        // Set default question set if one exists
        const defaultSet = sets.find(set => set.is_default);
        if (defaultSet) {
          setSelectedQuestionSet(defaultSet.id);
        }
      }

      // Fetch recent quiz history
      const historyResponse = await fetchAuthAPI(`${API_URL}/api/user/quiz-history`);
      if (historyResponse.ok) {
        const historyData = await historyResponse.json();
        setRecentQuizzes(historyData.quizzes || []);
      }
    } catch (err) {
      console.error('Error fetching dashboard data:', err);
      setError('Failed to load dashboard data');
    } finally {
      setLoading(false);
    }
  };

  const reviewQuestions = () => {
    const set = questionSets.find(item => item.id === selectedQuestionSet);
    setReviewSet(set || { id: 'standard', name: 'Standard questions' });
  };

  const visibleQuizzes = recentQuizzes.slice(0, 5);

  const formatDate = (dateString) => {
    const date = new Date(dateString);
    return date.toLocaleDateString('en-US', { 
      month: 'short', 
      day: 'numeric', 
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  return (
    <main className="dashboard-page">
      <div className="dashboard-container">
        <header className="dashboard-hero">
          <div className="dashboard-greeting">
            <h1>Christmas Quiz</h1>
            <p>Welcome back, <strong>{userData.username}</strong>.</p>
          </div>
          <button type="button" className="dashboard-logout" onClick={onLogout}>
            Log out
          </button>
        </header>

        {error && <p className="dashboard-error" role="alert">{error}</p>}

        <div className="dashboard-content">
          <section className="dashboard-card dashboard-create" aria-labelledby="dashboard-create-heading">
            <h2 id="dashboard-create-heading">Create a quiz</h2>
            <div className="dashboard-create-controls">
              <div className="dashboard-select">
                <label htmlFor="questionSet">Question set</label>
                <select id="questionSet" value={selectedQuestionSet}
                  onChange={event => setSelectedQuestionSet(event.target.value)} disabled={loading}>
                  <option value="standard">Standard questions</option>
                  {questionSets.map(set => (
                    <option key={set.id} value={set.id}>
                      {set.name} ({set.question_count}/24){set.is_default ? ' · Default' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <button type="button" className="dashboard-primary" onClick={reviewQuestions} disabled={loading}>
                Review questions <span aria-hidden="true">→</span>
              </button>
            </div>
            {!loading && questionSets.length === 0 && (
              <p className="dashboard-hint">
                <button type="button" className="dashboard-inline-button" onClick={onNavigateToQuestions}>
                  Create a custom question set
                </button>
              </p>
            )}
          </section>

          <section className="dashboard-card dashboard-recent" aria-labelledby="dashboard-recent-heading">
            <h2 id="dashboard-recent-heading">Recent quizzes</h2>
            {loading ? (
              <p className="dashboard-empty" role="status">Loading quizzes…</p>
            ) : recentQuizzes.length === 0 ? (
              <p className="dashboard-empty">No quizzes hosted yet.</p>
            ) : (
              <ul className="dashboard-games">
                {visibleQuizzes.map(quiz => (
                  <li key={quiz.quiz_id} className="dashboard-game">
                    <div className="dashboard-game-info">
                      <div className="dashboard-game-heading">
                        <h3>{quiz.question_set_name || 'Standard questions'}</h3>
                        <span className="dashboard-game-status" data-started={quiz.started}>
                          {quiz.completed || quiz.all_completed ? 'Finished' : quiz.started ? 'Started' : 'Waiting'}
                        </span>
                      </div>
                      <div className="dashboard-game-meta">
                        <time dateTime={quiz.created_at}>{formatDate(quiz.created_at)}</time>
                        <QuizPlayerCount count={quiz.player_count} names={quiz.player_names} />
                        <span>{quiz.top_score} pts</span>
                      </div>
                    </div>
                    <div className="dashboard-game-links">
                      <a href={`/host/${quiz.quiz_id}`}>{quiz.started ? 'Display' : 'Waiting room'}</a>
                      <a href={`/host/${quiz.quiz_id}/control`}>Host controls</a>
                      <button type="button" onClick={() => setQuizToDelete(quiz)}>Delete</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <aside className="dashboard-tools dashboard-card" aria-labelledby="dashboard-tools-heading">
            <h2 id="dashboard-tools-heading">Quiz tools</h2>
            <div className="dashboard-tool-list">
              <button type="button" className="dashboard-tool" onClick={onNavigateToQuestions}>
                <span className="dashboard-tool-icon" aria-hidden="true">✎</span>
                <span><strong>Manage questions</strong><small>Edit questions, intros, and media</small></span>
                <span className="dashboard-tool-arrow" aria-hidden="true">→</span>
              </button>
              <button type="button" className="dashboard-tool" onClick={onNavigateToHistory}>
                <span className="dashboard-tool-icon" aria-hidden="true">↺</span>
                <span><strong>Quiz history</strong><small>Past games and results</small></span>
                <span className="dashboard-tool-arrow" aria-hidden="true">→</span>
              </button>
            </div>

            {!loading && (
              <dl className="dashboard-overview" aria-label="Quiz activity">
                <div><dt>Question sets</dt><dd>{questionSets.length}</dd></div>
                <div><dt>Recent games</dt><dd>{visibleQuizzes.length}</dd></div>
                <div><dt>Players in recent games</dt><dd>{visibleQuizzes.reduce((sum, quiz) => sum + quiz.player_count, 0)}</dd></div>
              </dl>
            )}
          </aside>
        </div>
      </div>
      {reviewSet && (
        <QuizCreateReview questionSet={reviewSet} onDismiss={() => setReviewSet(null)} onCreated={data => {
          setReviewSet(null);
          onCreateQuiz(data);
        }} />
      )}
      {quizToDelete && (
        <QuizDeleteDialog quiz={quizToDelete} onDismiss={() => setQuizToDelete(null)} onDeleted={quizId => {
          setRecentQuizzes(quizzes => quizzes.filter(quiz => quiz.quiz_id !== quizId));
          setQuizToDelete(null);
        }} />
      )}
    </main>
  );
}

export default DashboardPage;
