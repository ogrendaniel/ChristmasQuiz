import { act, fireEvent, render, screen } from '@testing-library/react';
import { fetchAPI } from '../config';
import QuestionPage from './QuestionPage';

jest.mock('../config', () => ({ API_URL: '', fetchAPI: jest.fn(), fetchAuthAPI: jest.fn() }));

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
