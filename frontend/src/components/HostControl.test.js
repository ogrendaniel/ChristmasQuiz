import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { fetchAPI, fetchAuthAPI } from '../config';
import HostControl from './HostControl';
import QuizPage from './QuizPage';

jest.mock('../config', () => ({ API_URL: '', fetchAPI: jest.fn(), fetchAuthAPI: jest.fn() }));

const reply = data => ({ ok: true, json: async () => data });
const questionText = 'Name the candy brand.';
const quizId = 'test-quiz';

beforeEach(() => {
  jest.resetAllMocks();
});

test('the host reads private notes, controls the display, and adjusts an answer', async () => {
  let state = {
    started: true, days: [1, 2], presentation: { day_number: null, revision: 0 },
    question: {
      day_number: 1, intro_text: 'Read this aloud.', question_text: questionText,
      correct_answer: 'Cloetta', revealed: false,
    },
    players: [{ id: 'ada', name: 'Ada', has_answered: false }],
  };
  fetchAuthAPI.mockImplementation(async (path, options) => {
    if (path.endsWith('/presentation')) {
      state = { ...state, presentation: { ...JSON.parse(options.body), revision: state.presentation.revision + 1 } };
      return reply(state.presentation);
    }
    if (path.endsWith('/reveal')) {
      state = {
        ...state, question: { ...state.question, revealed: true },
        players: [{ id: 'ada', name: 'Ada', has_answered: true, answer: 'Cloetta in Sweden', points_earned: 0, is_correct: false }],
      };
      return reply({ question_text: questionText });
    }
    if (path.endsWith('/answer/1')) {
      const score = JSON.parse(options.body);
      state = { ...state, players: [{ ...state.players[0], ...score }] };
      return reply(score);
    }
    return reply(state);
  });

  render(<HostControl quizId={quizId} />);
  expect(await screen.findByText('Read this aloud.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Show door on display' }));
  expect(await screen.findByText('Day 1 is on the display.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Reveal question' }));
  expect(await screen.findByText('Cloetta in Sweden')).toBeVisible();

  const answers = screen.getByRole('region', { name: 'Player answers' });
  fireEvent.click(within(answers).getByRole('checkbox', { name: 'Correct' }));
  fireEvent.change(within(answers).getByRole('spinbutton', { name: 'Points' }), { target: { value: '7' } });
  fireEvent.click(within(answers).getByRole('button', { name: 'Save' }));
  expect(await within(answers).findByText('7 pts')).toBeVisible();
  expect(fetchAuthAPI).toHaveBeenCalledWith(
    '/api/quiz/' + quizId + '/player/ada/answer/1',
    { method: 'PUT', body: JSON.stringify({ points_earned: 7, is_correct: true }) },
  );
  fireEvent.click(screen.getByRole('button', { name: 'Show calendar' }));
  expect(await screen.findByText('Calendar is on the display.')).toBeVisible();
});

test('the display follows the host and shows answer progress without a reveal button', async () => {
  jest.useFakeTimers();
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = () => ({ matches: true });
  let presentation = { day_number: null, revision: 0 };
  let revealed = false;
  const introMedia = { images: ['blob:question-photo'], video_url: '/images/clip.mp4' };
  fetchAuthAPI.mockImplementation(async path => reply(path.endsWith('/presentation')
    ? presentation : { players: [{ id: 'ada', name: 'Ada', has_answered: true }] }));
  fetchAPI.mockImplementation(async path => reply(path.endsWith('/leaderboard')
    ? { leaderboard: [{ player_id: 'ada', rank: 1, username: 'Ada', score: 7 }] }
    : { ...introMedia, question_text: revealed ? questionText : null }));
  const { unmount } = render(<QuizPage quizData={{ quiz_id: quizId }} isHost />);
  try {
    await act(async () => {});
    expect(screen.getByRole('heading', { name: 'Advent Calendar' })).toBeVisible();
    presentation = { day_number: 1, revision: 1 };
    await act(async () => { jest.advanceTimersByTime(1200); });
    expect(screen.getByRole('heading', { name: 'Day 1' })).toBeVisible();
    expect(screen.getByRole('img', { name: 'Question visual 1' })).toBeVisible();
    expect(screen.getByLabelText('Intro video')).toBeVisible();
    expect(screen.queryByRole('heading', { name: questionText })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reveal question' })).not.toBeInTheDocument();

    revealed = true;
    await act(async () => { jest.advanceTimersByTime(1500); });
    expect(screen.getByRole('heading', { name: questionText })).toBeVisible();
    expect(screen.queryByRole('img', { name: 'Question visual 1' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Intro video')).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Answered' })).toBeVisible();
    expect(screen.getByText('Leaderboard')).toBeVisible();

    presentation = { day_number: null, revision: 2 };
    await act(async () => { jest.advanceTimersByTime(1200); });
    expect(screen.getByRole('heading', { name: 'Advent Calendar' })).toBeVisible();
  } finally {
    unmount();
    window.matchMedia = originalMatchMedia;
    jest.useRealTimers();
  }
});

test('opening a door keeps the calendar in place while the intro loads and restores door focus on return', async () => {
  const route = '/api/questions/1?quiz_id=' + quizId;
  fetchAPI.mockImplementation(async path => reply(path === route
    ? { question_text: null, images: ['blob:advent-photo'] }
    : { leaderboard: [], answered_questions: [] }));
  const { container } = render(<QuizPage quizData={{ quiz_id: quizId }} playerData={{ player_id: 'ada' }} />);

  const door = screen.getByRole('button', { name: 'Open day 1' });
  door.focus();
  fireEvent.click(door);
  const scene = container.querySelector('.door-scene');
  expect(door).toHaveAttribute('data-opening', 'true');
  expect(door.closest('main')).toHaveAttribute('inert');
  expect(scene).toHaveAttribute('inert');
  expect(await screen.findByAltText('Question visual 1')).toBeInTheDocument();

  fireEvent.animationEnd(door.querySelector('.door-leaf'));
  expect(door).toBeInTheDocument();
  fireEvent.animationEnd(scene);
  expect(door).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Calendar' })).toHaveFocus();
  expect(fetchAPI.mock.calls.filter(([path]) => path === route)).toHaveLength(1);

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Calendar' })); });
  expect(screen.getByRole('button', { name: 'Open day 1' })).toHaveFocus();
});
