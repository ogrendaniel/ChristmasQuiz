import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { fetchAuthAPI } from '../config';
import DashboardPage from './DashboardPage';

jest.mock('../config', () => ({ API_URL: '', fetchAuthAPI: jest.fn() }));

const ok = data => ({ ok: true, json: async () => data });
const questionSet = { id: 'julquiz', name: 'Julquiz 2026', question_count: 1, is_default: true };
const quizzes = [
  { quiz_id: 'waiting', question_set_name: 'Waiting quiz', started: false, player_names: ['Clara'] },
  { quiz_id: 'started', question_set_name: 'Started quiz', started: true, player_names: ['Ada', 'Bertil'] },
].map(quiz => ({ ...quiz, created_at: '2026-12-07T17:20:00', player_count: quiz.player_names.length, top_score: 0 }));

beforeEach(() => {
  jest.clearAllMocks();
  fetchAuthAPI.mockImplementation(async (path, options) => {
    if (path === '/api/question-sets') return ok({ question_sets: [questionSet] });
    if (path === '/api/user/quiz-history') return ok({ quizzes });
    if (path === '/api/quiz/create') return ok({ quiz_id: 'new-quiz' });
    if (path === '/api/question-sets/julquiz/questions') {
      return ok({ questions: [{ day_number: 1, question_text: 'Which city hosts the Christmas market?' }] });
    }
    if (options?.method === 'DELETE') return ok({});
    throw new Error(`Unexpected request to ${path}`);
  });
});

const dialogMethods = HTMLDialogElement.prototype;
const originalShowModal = dialogMethods.showModal;
const originalClose = dialogMethods.close;

beforeAll(() => {
  dialogMethods.showModal = function () { this.setAttribute('open', ''); };
  dialogMethods.close = function () { this.removeAttribute('open'); };
});

afterAll(() => {
  dialogMethods.showModal = originalShowModal;
  dialogMethods.close = originalClose;
});

test('reviewing the selected questions requires a separate action to create the quiz', async () => {
  const onCreateQuiz = jest.fn();
  render(<DashboardPage userData={{ username: 'Daniel' }} onCreateQuiz={onCreateQuiz} />);
  await screen.findByRole('heading', { name: 'Waiting quiz' });
  fireEvent.click(screen.getByRole('button', { name: 'Review questions' }));

  const review = screen.getByRole('dialog', { name: questionSet.name });
  expect(await within(review).findByText('Which city hosts the Christmas market?')).toBeVisible();
  expect(fetchAuthAPI.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);
  fireEvent.click(within(review).getByRole('button', { name: /Create quiz/ }));

  expect(fetchAuthAPI).toHaveBeenCalledWith('/api/quiz/create', {
    method: 'POST', body: JSON.stringify({ question_set_id: questionSet.id }),
  });
  await waitFor(() => expect(onCreateQuiz).toHaveBeenCalledWith({ quiz_id: 'new-quiz' }));
});

test.each(quizzes)('deleting the $quiz_id quiz requires confirmation', async quiz => {
  render(<DashboardPage userData={{ username: 'Daniel' }} />);
  const title = await screen.findByRole('heading', { name: quiz.question_set_name });
  const remove = within(title.closest('li')).getByRole('button', { name: 'Delete' });
  fireEvent.click(remove);
  const dialog = screen.getByRole('dialog', { name: 'Delete this quiz?' });
  expect(within(dialog).getByText(quiz.question_set_name)).toBeVisible();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(fetchAuthAPI.mock.calls.some(([, options]) => options?.method === 'DELETE')).toBe(false);

  fireEvent.click(remove);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete quiz' }));
  expect(fetchAuthAPI).toHaveBeenCalledWith(`/api/quiz/${quiz.quiz_id}`, { method: 'DELETE' });
  await waitFor(() => expect(screen.queryByRole('heading', { name: quiz.question_set_name })).not.toBeInTheDocument());
  expect(screen.getByRole('heading', { name: quizzes.find(other => other !== quiz).question_set_name })).toBeVisible();
});

test('player counts reveal the names for their own quiz on hover or activation', async () => {
  render(<DashboardPage userData={{ username: 'Daniel' }} />);
  const count = await screen.findByRole('button', { name: '2 players' });
  const pointerOver = new Event('pointerover', { bubbles: true });
  Object.defineProperty(pointerOver, 'pointerType', { value: 'mouse' });
  fireEvent(count, pointerOver);
  const playerList = screen.getByRole('list', { name: 'Player names' });
  expect(playerList).toHaveTextContent('Ada');
  expect(playerList).toHaveTextContent('Bertil');
  expect(playerList).not.toHaveTextContent('Clara');
  fireEvent.pointerOut(count);
  expect(playerList).not.toBeVisible();

  const singleCount = screen.getByRole('button', { name: '1 player' });
  fireEvent.click(singleCount);
  expect(screen.getByRole('list', { name: 'Player names' })).toHaveTextContent('Clara');
  fireEvent.keyDown(singleCount, { key: 'Escape' });
  expect(singleCount).toHaveAttribute('aria-expanded', 'false');
});
