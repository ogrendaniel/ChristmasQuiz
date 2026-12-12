import React, { useCallback, useEffect, useRef, useState } from 'react';
import './QuestionManager.css';
import { API_URL, fetchAuthAPI } from '../config';
import DoorPreview from './DoorPreview';
import QuestionPage from './QuestionPage';

const days = Array.from({ length: 24 }, (_, index) => index + 1);
const pictureFields = ['image_1', 'image_2', 'image_3', 'image_4', 'image_5'];
const uploadPath = '/api/question-media/';
const pictureTypes = 'image/*,.heic,.heif';
const videoTypes = 'video/*,.mov';

async function request(path, options) {
  const response = await fetchAuthAPI(API_URL + path, options);
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = data?.detail;
    throw new Error(typeof detail === 'string' ? detail : detail?.[0]?.msg || 'Request failed. Try again.');
  }
  return data;
}

function localImagePath(value) {
  if (value.startsWith('/images/')) return '/api/image/' + value.slice('/images/'.length);
  if (value.startsWith('/api/image/')) return value;
  return null;
}

function makeDraft(day, question) {
  const pictures = pictureFields.map(field => {
    const value = question?.[field] || '';
    const localPath = localImagePath(value);
    const source = value.startsWith(uploadPath) ? 'upload' : localPath ? 'local' : 'url';
    return { id: field, source, value };
  });
  const lastPicture = pictures.reduce((last, picture, index) => picture.value ? index : last, -1);

  return {
    editing: Boolean(question),
    day,
    intro: question?.intro_text || '',
    prompt: question?.question_text || '',
    answer: question?.correct_answer || '',
    video: {
      source: question?.video_url && !question.video_url.startsWith(uploadPath) ? 'url' : 'upload',
      value: question?.video_url || '',
    },
    pictures: pictures.slice(0, lastPicture + 1),
  };
}

function questionPayload(draft) {
  const pictures = Object.fromEntries(
    pictureFields.map((field, index) => [field, draft.pictures[index]?.value.trim() ?? ''])
  );
  return {
    day_number: draft.day,
    question_text: draft.prompt,
    correct_answer: draft.answer,
    intro_text: draft.intro.trim() || null,
    video_url: draft.video.value.trim(),
    ...pictures,
  };
}

function selectedFiles(draft) {
  const files = {};
  draft.pictures.forEach((picture, index) => {
    if (picture.file) files[pictureFields[index]] = picture.file;
  });
  if (draft.video.file) files.video_url = draft.video.file;
  return files;
}

function videoPreviewUrl(value) {
  try {
    if (value.startsWith(uploadPath)) return API_URL + value;
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function QuestionPreview({ question, onClose }) {
  const dialogRef = useRef(null);
  const [completed, setCompleted] = useState(false);
  const hasMedia = Boolean(question.images.length || question.video_url);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog ref={dialogRef} className="manager-preview" aria-labelledby="manager-preview-title" onClose={onClose}>
      <header className="manager-preview-header">
        <h2 id="manager-preview-title">Door preview</h2>
        <div className="manager-actions">
          {hasMedia && (
            <button className="manager-button" type="button" onClick={() => setCompleted(!completed)}>
              {completed ? 'Back to intro' : 'Completed door'}
            </button>
          )}
          <button className="manager-button" type="button" onClick={() => dialogRef.current.close()} autoFocus>Close</button>
        </div>
      </header>
      {completed ? (
        <div className="manager-completed-preview">
          <div className="advent-door" data-status="media" role="img" aria-label={'Day ' + question.day_number + ' after everyone answers'}>
            <DoorPreview day={question.day_number} imageUrl={question.images[0]} hasVideo={Boolean(question.video_url)} />
          </div>
        </div>
      ) : (
        <QuestionPage dayNumber={question.day_number} previewQuestion={question} />
      )}
    </dialog>
  );
}

function QuestionManager({ onBack }) {
  const [questionSets, setQuestionSets] = useState([]);
  const [selectedSetId, setSelectedSetId] = useState(null);
  const [questions, setQuestions] = useState([]);
  const [loadingSets, setLoadingSets] = useState(true);
  const [loadingQuestions, setLoadingQuestions] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [newSetName, setNewSetName] = useState(null);
  const [draft, setDraft] = useState(null);
  const [availableImages, setAvailableImages] = useState([]);
  const [preview, setPreview] = useState(null);
  const editorHeading = useRef(null);
  const pictureId = useRef(0);
  const selectedSet = questionSets.find(set => set.id === selectedSetId);
  const availableDays = days.filter(day => !questions.some(question => question.day_number === day));

  useEffect(() => () => {
    preview?.objectUrls.forEach(url => URL.revokeObjectURL(url));
  }, [preview]);

  const refreshSets = useCallback(async (signal) => {
    const data = await request('/api/question-sets', { signal });
    const sets = data.question_sets || [];
    if (!signal?.aborted) setQuestionSets(sets);
    return sets;
  }, []);

  const refreshQuestions = useCallback(async (setId, signal) => {
    const data = await request('/api/question-sets/' + setId + '/questions', { signal });
    if (!signal?.aborted) setQuestions(data.questions || []);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    refreshSets(signal).then(sets => {
      if (!signal.aborted) {
        const initialSet = sets.find(set => set.is_default) || sets[0];
        if (initialSet) {
          setLoadingQuestions(true);
          setSelectedSetId(initialSet.id);
        }
      }
    }).catch(error => {
      if (!signal.aborted) setError(error.message);
    }).finally(() => {
      if (!signal.aborted) setLoadingSets(false);
    });

    request('/api/images', { signal }).then(data => {
      if (!signal.aborted) setAvailableImages(data.images || []);
    }).catch(error => {
      if (!signal.aborted) console.error('Error loading local images:', error);
    });

    return () => controller.abort();
  }, [refreshSets]);

  useEffect(() => {
    if (!selectedSetId) return;
    const controller = new AbortController();
    const { signal } = controller;

    refreshQuestions(selectedSetId, signal).catch(error => {
      if (!signal.aborted) setError(error.message);
    }).finally(() => {
      if (!signal.aborted) setLoadingQuestions(false);
    });

    return () => controller.abort();
  }, [refreshQuestions, selectedSetId]);

  const selectSet = (id) => {
    if (id === selectedSetId) return;
    setDraft(null);
    setQuestions([]);
    setLoadingQuestions(Boolean(id));
    setSelectedSetId(id);
  };

  const mutate = async (action) => {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await action();
    } catch (error) {
      setError(error.message);
    } finally {
      setSaving(false);
    }
  };

  const createSet = (event) => {
    event.preventDefault();
    if (!newSetName.trim()) return;

    mutate(async () => {
      const data = await request('/api/question-sets', {
        method: 'POST',
        body: JSON.stringify({ name: newSetName.trim() }),
      });
      await refreshSets();
      selectSet(data.question_set_id);
      setNewSetName(null);
    });
  };

  const deleteSet = (set) => {
    if (!window.confirm('Delete "' + set.name + '" and all its questions?')) return;

    mutate(async () => {
      await request('/api/question-sets/' + set.id, { method: 'DELETE' });
      const sets = await refreshSets();
      if (selectedSetId === set.id) selectSet(sets[0]?.id || null);
    });
  };

  const setDefault = (id) => mutate(async () => {
    await request('/api/question-sets/' + id + '/default', { method: 'PUT' });
    await refreshSets();
  });

  const saveQuestion = (event) => {
    event.preventDefault();
    if (!selectedSetId || !draft) return;

    mutate(async () => {
      const base = '/api/question-sets/' + selectedSetId;
      const payload = JSON.stringify(questionPayload(draft));
      const files = Object.entries(selectedFiles(draft));
      if (files.length) {
        for (const [field, file] of files) {
          const video = field === 'video_url';
          const limit = video ? 50 : 8;
          if (file.size > limit * 1024 * 1024) {
            throw new Error(`Choose a ${video ? 'video' : 'picture'} up to ${limit} MB.`);
          }
        }
        const form = new FormData();
        form.append('question', payload);
        files.forEach(([field, file]) => form.append(field, file));
        await request(base + '/questions-with-media' + (draft.editing ? '?edit=true' : ''), {
          method: 'POST', body: form,
        });
      } else {
        const path = base + '/questions' + (draft.editing ? '/' + draft.day : '');
        await request(path, { method: draft.editing ? 'PUT' : 'POST', body: payload });
      }
      setDraft(null);
      await Promise.all([refreshQuestions(selectedSetId), refreshSets()]);
    });
  };

  const deleteQuestion = (day) => {
    if (!window.confirm('Delete the question for Day ' + day + '?')) return;

    mutate(async () => {
      await request('/api/question-sets/' + selectedSetId + '/questions/' + day, { method: 'DELETE' });
      await Promise.all([refreshQuestions(selectedSetId), refreshSets()]);
      if (draft?.editing && draft.day === day) setDraft(null);
    });
  };

  const startDraft = (question) => {
    setDraft(makeDraft(question?.day_number || availableDays[0], question));
    requestAnimationFrame(() => editorHeading.current?.focus());
  };

  const updateDraft = (key, value) => setDraft(current => ({ ...current, [key]: value }));

  const updatePicture = (index, picture) => {
    setDraft(current => ({
      ...current,
      pictures: current.pictures.map((existing, position) => position === index ? { id: existing.id, ...picture } : existing),
    }));
  };

  const showPreview = (question, files = {}) => {
    const objectUrls = Object.fromEntries(
      Object.entries(files).map(([field, file]) => [field, URL.createObjectURL(file)])
    );
    const images = pictureFields.map(field => objectUrls[field] || question[field]?.trim()).filter(Boolean).map(value => {
      const path = localImagePath(value);
      return path ? API_URL + path : value;
    });

    setPreview({
      day_number: question.day_number,
      question_text: question.question_text.trim() || 'Your question will appear here.',
      images,
      video_url: objectUrls.video_url || videoPreviewUrl(question.video_url),
      objectUrls: Object.values(objectUrls),
    });
  };

  return (
    <>
      <main className="question-manager-page">
        <div className="manager-shell">
          <header className="manager-title">
            <button type="button" className="manager-button manager-back" onClick={onBack}>← Dashboard</button>
            <h1>Question Manager</h1>
          </header>

          {error && (
            <div className="manager-error" role="alert">
              <span>{error}</span>
              <button type="button" className="manager-button" onClick={() => setError('')}>Dismiss</button>
            </div>
          )}

          <div className="manager-layout">
            <aside className="manager-panel manager-sets">
              <div className="manager-panel-header">
                <h2>Question sets</h2>
                <button type="button" className="manager-button" onClick={() => setNewSetName('')} disabled={saving || newSetName !== null}>
                  New set
                </button>
              </div>

              {newSetName !== null && (
                <form className="manager-new-set" onSubmit={createSet}>
                  <label htmlFor="manager-set-name">Set name</label>
                  <input id="manager-set-name" value={newSetName} onChange={event => setNewSetName(event.target.value)} required autoFocus />
                  <div className="manager-actions">
                    <button type="submit" className="manager-button manager-primary" disabled={saving}>Create</button>
                    <button type="button" className="manager-button" onClick={() => setNewSetName(null)} disabled={saving}>Cancel</button>
                  </div>
                </form>
              )}

              {loadingSets ? <p className="manager-muted">Loading sets…</p> : (
                <ul className="manager-set-list">
                  {questionSets.map(set => (
                    <li key={set.id}>
                      <button
                        type="button"
                        className="manager-set-button"
                        aria-pressed={selectedSetId === set.id}
                        onClick={() => selectSet(set.id)}
                        disabled={saving}
                      >
                        <span>{set.name}</span>
                        <small>{set.question_count}/24{set.is_default ? ' · Default' : ''}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </aside>

            <section className="manager-panel manager-questions" aria-label="Questions">
              {selectedSet ? (
                <>
                  <header className="manager-panel-header manager-questions-header">
                    <div>
                      <h2>{selectedSet.name}</h2>
                      <p className="manager-muted">{selectedSet.question_count} of 24 doors set up</p>
                    </div>
                    <div className="manager-actions">
                      {!selectedSet.is_default && (
                        <button type="button" className="manager-button" onClick={() => setDefault(selectedSet.id)} disabled={saving}>
                          Set as default
                        </button>
                      )}
                      <button type="button" className="manager-button manager-danger" onClick={() => deleteSet(selectedSet)} disabled={saving}>
                        Delete set
                      </button>
                      <button
                        type="button"
                        className="manager-button manager-primary"
                        onClick={() => startDraft()}
                        disabled={saving || loadingQuestions || !availableDays.length || Boolean(draft)}
                      >
                        Add question
                      </button>
                    </div>
                  </header>

                  {draft && (
                    <form className="manager-editor" onSubmit={saveQuestion}>
                      <header className="manager-editor-header">
                        <h3 ref={editorHeading} tabIndex={-1}>{draft.editing ? 'Edit question' : 'New question'}</h3>
                        <div className="manager-day-field">
                          <label htmlFor="manager-question-day">Door</label>
                          <select
                            id="manager-question-day"
                            value={draft.day}
                            onChange={event => updateDraft('day', Number(event.target.value))}
                            disabled={draft.editing || saving}
                          >
                            {(draft.editing ? [draft.day] : availableDays).map(day => (
                              <option key={day} value={day}>Day {day}</option>
                            ))}
                          </select>
                        </div>
                      </header>

                      <div className="manager-field">
                        <label htmlFor="manager-intro">Host intro</label>
                        <textarea id="manager-intro" rows={5} value={draft.intro}
                          onChange={event => updateDraft('intro', event.target.value)}
                          disabled={saving} aria-describedby="manager-intro-description" />
                        <small id="manager-intro-description" className="manager-muted">
                          Private notes to read aloud before revealing the question.
                        </small>
                      </div>

                      <fieldset className="manager-stage" disabled={saving}>
                        <legend>When the door opens</legend>
                        <div className="manager-stage-body">
                          <p className="manager-muted">Pictures and video appear before you reveal the question.</p>
                          <div className="manager-picture-heading">
                            <h4>Pictures</h4>
                            <button
                              type="button"
                              className="manager-button"
                              disabled={draft.pictures.length >= pictureFields.length}
                              onClick={() => updateDraft('pictures', [
                                ...draft.pictures,
                                { id: 'new-' + pictureId.current++, source: 'upload', value: '' },
                              ])}
                            >
                              Add picture
                            </button>
                          </div>
                          {draft.pictures.map((picture, index) => {
                            const localPath = localImagePath(picture.value) || '';
                            return (
                              <div className="manager-picture-row" key={picture.id}>
                                <select
                                  aria-label={'Source for picture ' + (index + 1)}
                                  value={picture.source}
                                  onChange={event => updatePicture(index, { source: event.target.value, value: '' })}
                                >
                                  <option value="upload">From your device</option>
                                  <option value="local">On the server</option>
                                  <option value="url">Picture link</option>
                                </select>
                                {picture.source === 'upload' && (
                                  <div className="manager-file-field">
                                    <input type="file" accept={pictureTypes}
                                      aria-label={'Browse for picture ' + (index + 1)}
                                      onChange={event => updatePicture(index, { ...picture, file: event.target.files[0] })} />
                                    {picture.value && !picture.file && <small>Saved picture attached</small>}
                                  </div>
                                )}
                                {picture.source === 'local' && (
                                  <select
                                    aria-label={'Local picture ' + (index + 1)}
                                    value={localPath}
                                    onChange={event => updatePicture(index, { ...picture, value: event.target.value })}
                                  >
                                    <option value="">Choose a picture</option>
                                    {localPath && !availableImages.some(image => image.url === localPath) && (
                                      <option value={localPath}>{localPath.split('/').pop()}</option>
                                    )}
                                    {availableImages.map(image => <option key={image.url} value={image.url}>{image.name}</option>)}
                                  </select>
                                )}
                                {picture.source === 'url' && (
                                  <input
                                    type="url"
                                    aria-label={'Picture link ' + (index + 1)}
                                    placeholder="https://…"
                                    value={picture.value}
                                    onChange={event => updatePicture(index, { ...picture, value: event.target.value })}
                                  />
                                )}
                                <button
                                  type="button"
                                  className="manager-button manager-danger"
                                  aria-label={'Remove picture ' + (index + 1)}
                                  onClick={() => updateDraft('pictures', draft.pictures.filter((_, position) => position !== index))}
                                >
                                  Remove
                                </button>
                              </div>
                            );
                          })}

                          <div className="manager-field">
                            <label htmlFor="manager-video-source">Video</label>
                            <select id="manager-video-source" value={draft.video.source}
                              onChange={event => updateDraft('video', { source: event.target.value, value: '' })}>
                              <option value="upload">From your device</option>
                              <option value="url">Video link</option>
                            </select>
                            {draft.video.source === 'upload' ? (
                              <>
                                <input type="file" accept={videoTypes} aria-label="Browse for video"
                                  key={draft.video.clearCount || 0}
                                  aria-describedby="manager-video-hint"
                                  onChange={event => updateDraft('video', { ...draft.video, file: event.target.files[0] })} />
                                {draft.video.value && !draft.video.file && <small>Saved video attached</small>}
                                {(draft.video.value || draft.video.file) && (
                                  <button type="button" className="manager-button manager-remove-video"
                                    onClick={() => updateDraft('video', {
                                      source: 'upload', value: '', clearCount: (draft.video.clearCount || 0) + 1,
                                    })}>Remove video</button>
                                )}
                              </>
                            ) : (
                              <input type="url" pattern="https?://.+" placeholder="https://…"
                                aria-label="Video link" value={draft.video.value}
                                onChange={event => updateDraft('video', { ...draft.video, value: event.target.value })}
                                aria-describedby="manager-video-hint" />
                            )}
                            <p className="manager-muted" id="manager-video-hint">
                              {draft.video.source === 'upload' ? 'MP4, MOV or WebM, up to 50 MB.' : 'YouTube or a direct MP4 or WebM link.'}
                            </p>
                          </div>
                        </div>
                      </fieldset>

                      <fieldset className="manager-stage" disabled={saving}>
                        <legend>When you reveal the question</legend>
                        <div className="manager-stage-body">
                          <div className="manager-field">
                            <label htmlFor="manager-prompt">Question</label>
                            <textarea id="manager-prompt" rows={3} value={draft.prompt} onChange={event => updateDraft('prompt', event.target.value)} required />
                          </div>
                          <div className="manager-field">
                            <label htmlFor="manager-answer">Correct answer</label>
                            <input id="manager-answer" value={draft.answer} onChange={event => updateDraft('answer', event.target.value)} required />
                          </div>
                        </div>
                      </fieldset>

                      <footer className="manager-editor-footer">
                        <button type="button" className="manager-button manager-preview-button"
                          onClick={() => showPreview(questionPayload(draft), selectedFiles(draft))} disabled={saving}>
                          Preview door
                        </button>
                        <div className="manager-actions">
                          <button type="button" className="manager-button" onClick={() => setDraft(null)} disabled={saving}>Cancel</button>
                          <button type="submit" className="manager-button manager-primary" disabled={saving}>
                            {saving ? 'Saving…' : 'Save question'}
                          </button>
                        </div>
                      </footer>
                    </form>
                  )}

                  {loadingQuestions ? <p className="manager-muted manager-empty">Loading questions…</p> : (
                    questions.length ? (
                      <ul className="manager-question-list">
                        {questions.map(question => {
                          const photoCount = question.images?.length || 0;
                          const media = [photoCount ? photoCount + (photoCount === 1 ? ' picture' : ' pictures') : '', question.video_url ? 'Video' : ''].filter(Boolean).join(' · ');
                          return (
                            <li key={question.id} className="manager-question-row">
                              <div className="manager-question-info">
                                <h3>Day {question.day_number}</h3>
                                <p>{question.question_text}</p>
                                <div className="manager-question-meta">
                                  <span>Answer <strong>{question.correct_answer}</strong></span>
                                  {media && <span>{media}</span>}
                                </div>
                              </div>
                              <div className="manager-actions">
                                <button type="button" className="manager-button manager-preview-button" aria-label={'Preview day ' + question.day_number} onClick={() => showPreview(question)} disabled={saving}>
                                  Preview
                                </button>
                                <button type="button" className="manager-button" aria-label={'Edit day ' + question.day_number} onClick={() => startDraft(question)} disabled={saving || Boolean(draft)}>
                                  Edit
                                </button>
                                <button type="button" className="manager-button manager-danger" aria-label={'Delete day ' + question.day_number} onClick={() => deleteQuestion(question.day_number)} disabled={saving}>
                                  Delete
                                </button>
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      !draft && <p className="manager-muted manager-empty">Add a question to set up your first door.</p>
                    )
                  )}
                </>
              ) : (
                <p className="manager-muted manager-empty">{loadingSets ? 'Loading sets…' : 'Create a question set to start adding doors.'}</p>
              )}
            </section>
          </div>
        </div>
      </main>

      {preview && <QuestionPreview question={preview} onClose={() => setPreview(null)} />}
    </>
  );
}

export default QuestionManager;
