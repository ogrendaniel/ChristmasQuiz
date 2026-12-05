import React, { useEffect, useRef, useState } from 'react';
import './QuestionPage.css';
import { API_URL, fetchAPI, fetchAuthAPI } from '../config';

function getYouTubeId(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const { hostname, pathname, searchParams } = parsed;
  const [, first, second] = pathname.split('/');
  let id;

  if (hostname === 'youtu.be') {
    id = first;
  } else if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'www.youtube-nocookie.com'].includes(hostname)) {
    if (first === 'watch') id = searchParams.get('v');
    if (['embed', 'shorts', 'live'].includes(first)) id = second;
  }

  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}

function QuestionVideo({ url, autoPlay }) {
  const [failed, setFailed] = useState(false);
  const youtubeId = getYouTubeId(url);

  if (failed) {
    return <p className="question-message" role="status">Video unavailable.</p>;
  }

  if (youtubeId) {
    return (
      <iframe
        className="question-video question-video-embed"
        src={'https://www.youtube-nocookie.com/embed/' + youtubeId + (autoPlay ? '?autoplay=1' : '')}
        title="Intro video"
        referrerPolicy="strict-origin-when-cross-origin"
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
        allowFullScreen
      />
    );
  }

  return (
    // eslint-disable-next-line jsx-a11y/media-has-caption -- Direct clips are supplied by the host.
    <video
      className="question-video"
      src={url}
      aria-label="Intro video"
      controls
      autoPlay={autoPlay}
      playsInline
      preload="metadata"
      onError={() => setFailed(true)}
    />
  );
}

function QuestionPage({ dayNumber, quizData, playerData, isHost, mediaOnly = false, previewQuestion, onBack }) {
  const [liveQuestion, setLiveQuestion] = useState(null);
  const [previewRevealed, setPreviewRevealed] = useState(false);
  const [answer, setAnswer] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [revealing, setRevealing] = useState(false);
  const [revealError, setRevealError] = useState('');
  const [result, setResult] = useState(null);
  const [imageUrls, setImageUrls] = useState([]);
  const [playerStatus, setPlayerStatus] = useState([]);
  const resultDialog = useRef(null);
  const questionHeading = useRef(null);
  const focusOnReveal = useRef(false);
  const quizId = quizData?.quiz_id || playerData?.quiz_id;
  const questionUrl = `${API_URL}/api/questions/${dayNumber}?quiz_id=${quizId}`;
  const isPreview = Boolean(previewQuestion);
  const question = previewQuestion || liveQuestion;
  const images = question?.images;
  const questionText = mediaOnly || (isPreview && !previewRevealed) ? null : question?.question_text;
  const isRevealed = typeof questionText === 'string';
  const Page = isPreview ? 'div' : 'main';

  useEffect(() => {
    if (isPreview) return;

    const controller = new AbortController();
    const { signal } = controller;

    const fetchQuestion = async () => {
      try {
        const response = await fetchAPI(questionUrl, { signal, cache: 'no-store' });
        if (!response.ok) throw new Error('Question not found');
        const data = await response.json();
        if (!signal.aborted) setLiveQuestion(data);
      } catch (error) {
        if (!signal.aborted) console.error('Error fetching question:', error);
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    };

    fetchQuestion();
    return () => controller.abort();
  }, [isPreview, questionUrl]);

  useEffect(() => {
    if (!images?.length) {
      setImageUrls([]);
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const objectUrls = [];
    const loadImage = async (imageUrl) => {
      try {
        // Fetch as a blob so fetchAPI can add the ngrok header.
        const response = await fetchAPI(imageUrl, { signal });
        if (!response.ok) return imageUrl;
        const blob = await response.blob();
        if (signal.aborted) return null;

        const url = URL.createObjectURL(blob);
        objectUrls.push(url);
        return url;
      } catch {
        return signal.aborted ? null : imageUrl;
      }
    };

    Promise.all(images.map(loadImage)).then(urls => {
      if (!signal.aborted) setImageUrls(urls.filter(Boolean));
    });
    return () => {
      controller.abort();
      objectUrls.forEach(url => URL.revokeObjectURL(url));
    };
  }, [images]);

  useEffect(() => {
    if (isPreview || isHost || mediaOnly || questionText !== null) return;

    const controller = new AbortController();
    const { signal } = controller;
    const pollReveal = async () => {
      try {
        const response = await fetchAPI(questionUrl, { signal, cache: 'no-store' });
        if (response.ok) {
          const data = await response.json();
          if (!signal.aborted && typeof data.question_text === 'string') {
            setLiveQuestion(current => ({ ...current, question_text: data.question_text }));
            return;
          }
        }
      } catch (error) {
        if (!signal.aborted) console.error('Error checking question reveal:', error);
      }
      if (!signal.aborted) timer = setTimeout(pollReveal, 1500);
    };

    let timer = setTimeout(pollReveal, 1500);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [isHost, isPreview, mediaOnly, questionText, questionUrl]);

  useEffect(() => {
    if (isRevealed && focusOnReveal.current) {
      questionHeading.current?.focus();
      focusOnReveal.current = false;
    }
  }, [isRevealed]);

  useEffect(() => {
    if (isPreview || !isHost || !quizId || !isRevealed) return;

    const controller = new AbortController();
    const { signal } = controller;
    const fetchPlayerStatus = async () => {
      try {
        const response = await fetchAPI(`${API_URL}/api/quiz/${quizId}/players`, { signal });
        if (!response.ok) return;
        const { players } = await response.json();
        const statuses = await Promise.all(players.map(async (player) => {
          const playerAnswer = await fetchAPI(
            `${API_URL}/api/quiz/${quizId}/player/${player.player_id}/answer/${dayNumber}`,
            { signal }
          );
          return { id: player.player_id, name: player.player_name, hasAnswered: playerAnswer.ok };
        }));

        if (!signal.aborted) setPlayerStatus(statuses);
      } catch (error) {
        if (!signal.aborted) console.error('Error fetching player status:', error);
      }
    };

    fetchPlayerStatus();
    const interval = setInterval(fetchPlayerStatus, 3000);
    return () => {
      controller.abort();
      clearInterval(interval);
    };
  }, [dayNumber, isHost, isPreview, isRevealed, quizId]);

  useEffect(() => {
    if (result) resultDialog.current.showModal();
  }, [result]);

  const handleReveal = async () => {
    if (isPreview) {
      focusOnReveal.current = true;
      setPreviewRevealed(true);
      return;
    }
    if (revealing) return;

    setRevealing(true);
    setRevealError('');
    try {
      const response = await fetchAuthAPI(`${API_URL}/api/quiz/${quizId}/questions/${dayNumber}/reveal`, { method: 'POST' });
      const data = await response.json();
      if (!response.ok || typeof data.question_text !== 'string') throw new Error('Reveal failed');

      focusOnReveal.current = true;
      setLiveQuestion(current => ({ ...current, question_text: data.question_text }));
    } catch {
      setRevealError('Could not reveal the question. Try again.');
    } finally {
      setRevealing(false);
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (isPreview || !isRevealed || !answer.trim() || submitting) return;

    const failureMessage = 'Could not submit your answer. Try again.';
    setSubmitError('');
    setSubmitting(true);
    try {
      const response = await fetchAPI(`${API_URL}/api/questions/${dayNumber}/answer`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(playerData.teamToken ? { 'X-Team-Token': playerData.teamToken } : {}),
        },
        body: JSON.stringify({
          player_id: playerData.player_id || playerData.id,
          quiz_id: quizId,
          answer,
        }),
      });

      const data = await response.json().catch(() => null);
      if (response.ok && typeof data?.is_correct === 'boolean') {
        setResult(data);
      } else {
        setSubmitError(typeof data?.detail === 'string' ? data.detail : failureMessage);
      }
    } catch {
      setSubmitError(failureMessage);
    } finally {
      setSubmitting(false);
    }
  };

  const imageCount = imageUrls.length;

  return (
    <Page className={isPreview ? 'question-page question-page-preview' : 'question-page'}>
      <div className="question-shell">
        {!isPreview && (
          <button type="button" className="question-back" onClick={() => onBack()} autoFocus>
            <span aria-hidden="true">←</span> Calendar
          </button>
        )}

        <article className="question-card" aria-labelledby="question-day">
          <header className="question-heading">
            <span aria-hidden="true">✦</span>
            <h1 id="question-day">Day {dayNumber}</h1>
            <span aria-hidden="true">✦</span>
          </header>

          {!isPreview && loading && <p className="question-message" role="status">Opening door…</p>}
          {!isPreview && !loading && !question && (
            <p className="question-message" role="status">{mediaOnly ? 'Media unavailable.' : 'Question unavailable.'}</p>
          )}

          {question && (
            <>
              {(question.video_url || imageCount > 0) && (
                <div className="question-intro">
                  {question.video_url && <QuestionVideo url={question.video_url} autoPlay={mediaOnly} />}
                  {imageCount > 0 && (
                    <div className={`question-images question-images-${imageCount}`}>
                      {imageUrls.map((imageUrl, index) => (
                        <div key={imageUrl} className="question-image">
                          <img src={imageUrl} alt={`Question visual ${index + 1}`} />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {mediaOnly && !question.video_url && !question.images?.length && (
                <p className="question-message" role="status">Media unavailable.</p>
              )}

              {isPreview && !question.video_url && !images?.length && !isRevealed && (
                <p className="question-message question-preview-empty">Add a picture or video to see it here.</p>
              )}

              {!mediaOnly && (
                <div className="question-reveal">
                  <div aria-live="polite">
                    {isRevealed && <h2 ref={questionHeading} tabIndex={-1} className="question-text">{questionText}</h2>}
                  </div>
                  {!isRevealed && (
                    isHost || isPreview ? (
                      <>
                        <button type="button" className="question-reveal-button" onClick={handleReveal} disabled={revealing}>
                          {revealing ? 'Revealing…' : 'Reveal question'}
                        </button>
                        {revealError && <p className="question-message" role="alert">{revealError}</p>}
                      </>
                    ) : (
                      <p className="question-message" role="status">Waiting for the host to reveal the question…</p>
                    )
                  )}
                </div>
              )}

              {isRevealed && (isHost ? (
                playerStatus.length > 0 && (
                  <section className="question-player-status" aria-labelledby="question-answers">
                    <h3 id="question-answers">
                      Answers <span>{playerStatus.filter(player => player.hasAnswered).length}/{playerStatus.length}</span>
                    </h3>
                    <ul>
                      {playerStatus.map(player => (
                        <li key={player.id}>
                          <span>{player.name}</span>
                          <span
                            role="img"
                            aria-label={player.hasAnswered ? 'Answered' : 'Pending'}
                            className={player.hasAnswered ? 'has-answered' : undefined}
                          >
                            {player.hasAnswered ? '✓' : '…'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )
              ) : (
                <>
                  <form onSubmit={handleSubmit} className="question-answer-form">
                    <input
                      type="text"
                      id="answer"
                      aria-label="Your answer"
                      value={answer}
                      onChange={event => setAnswer(event.target.value)}
                      placeholder="Your answer"
                      disabled={submitting}
                    />
                    <button type="submit" disabled={isPreview || submitting || !answer.trim()}>
                      {submitting ? 'Submitting…' : 'Submit answer'}
                    </button>
                  </form>
                  {submitError && <p className="question-message" role="alert">{submitError}</p>}
                </>
              ))}
            </>
          )}
        </article>
      </div>

      {result && (
        <dialog
          ref={resultDialog}
          className="question-result"
          aria-labelledby="question-result-heading"
          onCancel={(event) => {
            event.preventDefault();
            onBack(true);
          }}
        >
          <span className="question-result-mark" aria-hidden="true">{result.is_correct ? '✦' : '×'}</span>
          <h2 id="question-result-heading">{result.is_correct ? 'Correct!' : 'Incorrect'}</h2>
          {!result.is_correct && (
            <p>Correct answer <strong>{result.correct_answer}</strong></p>
          )}
          <p><strong>{result.points_earned} pts</strong> earned · {result.total_score} total</p>
          <button type="button" onClick={() => onBack(true)}>Back to calendar</button>
        </dialog>
      )}
    </Page>
  );
}

export default QuestionPage;
