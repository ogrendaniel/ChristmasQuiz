import { fireEvent, render, screen } from '@testing-library/react';
import { fetchAPI } from '../config';
import QuestionPage from './QuestionPage';

jest.mock('../config', () => ({ API_URL: '', fetchAPI: jest.fn(), fetchAuthAPI: jest.fn() }));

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
