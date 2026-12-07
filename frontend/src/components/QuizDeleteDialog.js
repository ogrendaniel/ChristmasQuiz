import React, { useState } from 'react';
import { API_URL, fetchAuthAPI } from '../config';
import QuizDialog from './QuizDialog';

export default function QuizDeleteDialog({ quiz, onDismiss, onDeleted }) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const date = new Date(quiz.created_at).toLocaleString();
  const status = quiz.completed || quiz.all_completed ? 'Finished' : quiz.started ? 'Started' : 'Waiting';

  const deleteQuiz = async () => {
    if (deleting) return;
    setDeleting(true);
    setError('');
    try {
      const response = await fetchAuthAPI(`${API_URL}/api/quiz/${quiz.quiz_id}`, { method: 'DELETE' });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.detail || 'Could not delete the quiz. Please try again.');
      }
    } catch (err) {
      setError(err.message || 'Could not delete the quiz. Please try again.');
      setDeleting(false);
      return;
    }
    onDeleted(quiz.quiz_id);
  };

  return (
    <QuizDialog className="quiz-delete-dialog" titleId="delete-quiz-title"
      descriptionId="delete-quiz-description" busy={deleting} onDismiss={onDismiss}>
      <header className="quiz-dialog-header">
        <h2 id="delete-quiz-title">Delete this quiz?</h2>
      </header>
      <div className="quiz-dialog-body">
        <p><strong>{quiz.question_set_name || 'Standard questions'}</strong></p>
        <p className="quiz-dialog-meta">{status} · {date} · Code {quiz.quiz_id}</p>
        <p id="delete-quiz-description">This permanently deletes the session and its players, answers, and scores.</p>
        {error && <p className="quiz-dialog-error" role="alert">{error}</p>}
      </div>
      <footer className="quiz-dialog-footer">
        <button type="button" className="quiz-action" onClick={onDismiss} disabled={deleting} autoFocus>Cancel</button>
        <button type="button" className="quiz-action quiz-action-danger" onClick={deleteQuiz} disabled={deleting}>
          {deleting ? 'Deleting…' : 'Delete quiz'}
        </button>
      </footer>
    </QuizDialog>
  );
}
