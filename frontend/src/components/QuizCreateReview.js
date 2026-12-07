import React, { useEffect, useState } from 'react';
import { API_URL, fetchAuthAPI } from '../config';
import QuizDialog from './QuizDialog';

export default function QuizCreateReview({ questionSet, onDismiss, onCreated }) {
  const { id, name } = questionSet;
  const [questions, setQuestions] = useState(null);
  const [loadError, setLoadError] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const path = id === 'standard' ? '/api/questions/standard' : `/api/question-sets/${id}/questions`;

    async function loadQuestions() {
      try {
        const response = await fetchAuthAPI(`${API_URL}${path}`, { signal: controller.signal });
        if (!response.ok) throw new Error('Question review failed');
        const data = await response.json();
        if (!Array.isArray(data.questions)) throw new Error('Invalid question list');
        if (!controller.signal.aborted) setQuestions(data.questions);
      } catch {
        if (!controller.signal.aborted) setLoadError(true);
      }
    }

    loadQuestions();
    return () => controller.abort();
  }, [id]);

  const createQuiz = async () => {
    if (!questions || creating) return;
    setCreating(true);
    setCreateError('');
    let data;
    try {
      const response = await fetchAuthAPI(`${API_URL}/api/quiz/create`, {
        method: 'POST',
        body: JSON.stringify(id === 'standard' ? {} : { question_set_id: id })
      });
      data = await response.json().catch(() => null);
      if (!response.ok || !data?.quiz_id) {
        throw new Error(data?.detail || 'Could not create the quiz. Please try again.');
      }
    } catch (err) {
      setCreateError(err.message || 'Could not create the quiz. Please try again.');
      setCreating(false);
      return;
    }
    onCreated(data);
  };

  return (
    <QuizDialog className="quiz-review-dialog" titleId="review-quiz-title" busy={creating} onDismiss={onDismiss}>
      <header className="quiz-dialog-header">
        <h2 id="review-quiz-title">{name}</h2>
        {questions && <p>{questions.length} {questions.length === 1 ? 'question' : 'questions'}</p>}
      </header>
      <div className="quiz-dialog-body">
        {loadError ? (
          <p className="quiz-dialog-error" role="alert">Could not load the questions. Go back and try again.</p>
        ) : !questions ? (
          <p role="status">Loading questions…</p>
        ) : questions.length === 0 ? (
          <p role="status">This set has no questions yet.</p>
        ) : (
          <ul className="quiz-review-questions" aria-label="Questions in this set">
            {questions.map(question => (
              <li key={question.day_number}>
                <span>Day {question.day_number}</span>
                <p>{question.question_text}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
      <footer className="quiz-dialog-footer">
        {createError && <p className="quiz-dialog-error" role="alert">{createError}</p>}
        <button type="button" className="quiz-action" onClick={onDismiss} disabled={creating} autoFocus>Back to setup</button>
        <button type="button" className="quiz-action quiz-action-primary" onClick={createQuiz} disabled={!questions || creating}>
          {creating ? 'Creating…' : 'Create quiz →'}
        </button>
      </footer>
    </QuizDialog>
  );
}
