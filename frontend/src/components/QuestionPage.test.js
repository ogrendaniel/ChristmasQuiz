import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { fetchAPI } from '../config';
import QuestionPage from './QuestionPage';

jest.mock('../config', () => ({ API_URL: '', fetchAPI: jest.fn(), fetchAuthAPI: jest.fn() }));

test('a saved preview shows the first picture while the second downloads', async () => {
  const firstUrl = '/api/question-media/first.jpg';
  const secondUrl = '/api/question-media/second.jpg';
  let finishSecond;
  const secondDownload = new Promise(resolve => { finishSecond = resolve; });
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = jest.fn().mockReturnValueOnce('blob:first').mockReturnValueOnce('blob:second');
  URL.revokeObjectURL = jest.fn();
  fetchAPI.mockImplementation(async url => ({
    ok: true,
    blob: () => (url === secondUrl ? secondDownload : Promise.resolve(new Blob())),
  }));

  const { unmount } = render(<QuestionPage dayNumber={2}
    previewQuestion={{ question_text: 'What is this?', images: [firstUrl, secondUrl] }} />);

  try {
    const first = await screen.findByRole('img', { name: 'Question visual 1' });
    expect(first).toHaveAttribute('src', 'blob:first');
    expect(screen.getByText('Loading picture 2…')).toBeVisible();

    await act(async () => { finishSecond(new Blob()); });
    const second = screen.getByRole('img', { name: 'Question visual 2' });
    expect(second).toHaveAttribute('src', 'blob:second');
    fireEvent.error(second);
    expect(screen.getByText('Picture 2 is unavailable.')).toBeVisible();
    expect(first).toBeVisible();
  } finally {
    unmount();
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});

test('players see intro media, then the answer form, and can replay media from a completed door', async () => {
  jest.useFakeTimers();
  let revealed = false;
  const media = { images: ['blob:photo'], video_url: '/images/clip.mp4' };
  fetchAPI.mockImplementation(async () => ({
    ok: true,
    json: async () => ({ ...media, question_text: revealed ? 'Name the candy brand.' : null }),
  }));
  const player = <QuestionPage dayNumber={1} playerData={{ quiz_id: 'quiz', player_id: 'player' }} onBack={jest.fn()} />;
  const { rerender, unmount } = render(player);

  try {
    await act(async () => {});
    expect(screen.getByRole('img', { name: 'Question visual 1' })).toBeVisible();
    expect(screen.getByLabelText('Intro video')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Name the candy brand.' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Your answer' })).not.toBeInTheDocument();

    revealed = true;
    await act(async () => { jest.advanceTimersByTime(1500); });
    expect(screen.getByRole('heading', { name: 'Name the candy brand.' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Your answer' })).toBeVisible();
    expect(screen.queryByRole('img', { name: 'Question visual 1' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Intro video')).not.toBeInTheDocument();

    rerender(<QuestionPage key="completed" dayNumber={1} playerData={{ quiz_id: 'quiz', player_id: 'player' }}
      mediaOnly onBack={jest.fn()} />);
    await act(async () => {});
    expect(screen.getByRole('img', { name: 'Question visual 1' })).toBeVisible();
    expect(screen.getByLabelText('Intro video')).toHaveAttribute('autoplay');
    expect(screen.queryByRole('heading', { name: 'Name the candy brand.' })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Your answer' })).not.toBeInTheDocument();
  } finally {
    unmount();
    jest.useRealTimers();
  }
});

test.each([
  ['Father Christmas', true, 'Correct!'],
  ['Easter Bunny', false, 'Incorrect'],
])('shows the official answer after submitting %s', async (submission, correct, title) => {
  const originalShowModal = HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  fetchAPI.mockImplementation(async url => ({
    ok: true,
    json: async () => url.endsWith('/answer')
      ? { is_correct: correct, correct_answer: 'Santa Claus', points_earned: correct ? 10 : 0, total_score: 10 }
      : { question_text: 'Who brings presents on Christmas Eve?' },
  }));

  try {
    render(<QuestionPage dayNumber={1} playerData={{ quiz_id: 'quiz', player_id: 'player' }} onBack={jest.fn()} />);
    const answer = await screen.findByRole('textbox', { name: 'Your answer' });
    expect(screen.queryByText('Santa Claus')).not.toBeInTheDocument();
    fireEvent.change(answer, { target: { value: submission } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit answer' }));

    const result = await screen.findByRole('dialog', { name: title });
    const officialAnswer = within(result).getByText('Santa Claus');
    expect(officialAnswer).toBeVisible();
    expect(officialAnswer.closest('p')).toHaveTextContent('Correct answer Santa Claus');
  } finally {
    HTMLDialogElement.prototype.showModal = originalShowModal;
  }
});

test('a plain-text server error gives a readable message and keeps the answer for retry', async () => {
  fetchAPI.mockImplementation(async url => url.endsWith('/answer')
    ? { ok: false, json: async () => JSON.parse('Internal Server Error') }
    : { ok: true, json: async () => ({ question_text: 'Name the candy brand.' }) });

  render(<QuestionPage dayNumber={1} playerData={{ quiz_id: 'quiz', player_id: 'player' }} onBack={jest.fn()} />);
  const answer = await screen.findByRole('textbox', { name: 'Your answer' });
  fireEvent.change(answer, { target: { value: 'Cloetta' } });
  fireEvent.click(screen.getByRole('button', { name: 'Submit answer' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('Could not submit your answer. Try again.');
  expect(answer).toHaveValue('Cloetta');
  expect(screen.getByRole('button', { name: 'Submit answer' })).toBeEnabled();
});
