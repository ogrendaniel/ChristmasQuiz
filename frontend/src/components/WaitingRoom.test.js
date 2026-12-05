import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { webcrypto } from 'crypto';
import QRCode from 'qrcode';
import { fetchAPI, fetchAuthAPI } from '../config';
import { readTeamSession } from '../teamSession';
import JoinPage from './JoinPage';
import WaitingRoom from './WaitingRoom';

jest.mock('qrcode', () => ({ toCanvas: jest.fn() }));
jest.mock('../config', () => ({ API_URL: '', fetchAPI: jest.fn(), fetchAuthAPI: jest.fn() }));

const reply = data => ({ ok: true, json: async () => data });

beforeEach(() => {
  localStorage.clear();
  jest.clearAllMocks();
  QRCode.toCanvas.mockResolvedValue(undefined);
});

test('the organizer sees the signup QR after opening the final gift', async () => {
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = () => ({ matches: true });
  const draft = { mode: 'team', stage: 'draft', roster: [], team_size: 2, sizes: [] };
  const bag = { mode: 'team', stage: 'draw', sizes: [3], teams: [], turn: { id: 'turn1', number: 1 } };
  const drawing = {
    ...bag,
    turn: { ...bag.turn, picker: 'Ada', picks_left: 2, gifts: [{ id: 'gift1' }, { id: 'gift2' }] },
  };
  const firstGift = { id: 'gift1', name: 'Bertil' };
  const firstOpened = { ...drawing, turn: { ...drawing.turn, picks_left: 1, gifts: [firstGift, { id: 'gift2' }] } };
  const teams = [{ number: 1, members: ['Ada', 'Bertil', 'Clara'] }];
  const bothOpened = {
    ...drawing, teams,
    turn: { ...drawing.turn, picks_left: 0, gifts: [firstGift, { id: 'gift2', name: 'Clara' }] },
  };
  const signup = {
    mode: 'team', stage: 'join', sizes: [3],
    teams: [{ ...teams[0], code: '23456789', name: null }],
  };
  fetchAPI.mockImplementation(async () => reply({ players: [] }));
  fetchAuthAPI.mockImplementation(async (path, options) => {
    switch (path.split('/').pop()) {
      case 'begin': return reply(bag);
      case 'picker': return reply(drawing);
      case 'pick': return reply(JSON.parse(options.body).gift_id === 'gift1' ? firstOpened : bothOpened);
      case 'next': return reply(signup);
      default: return reply(options.method === 'PUT' ? draft : { mode: 'solo' });
    }
  });

  try {
    render(<WaitingRoom quizData={{ quiz_id: 'abcdef01' }} onStartQuiz={jest.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Team draw' }));
    fireEvent.change(await screen.findByLabelText(/who’s playing/i), { target: { value: 'Ada\nBertil\nClara' } });
    expect(screen.getByLabelText('Target team size')).toHaveValue(2);
    fireEvent.change(screen.getByLabelText('Target team size'), { target: { value: '3' } });
    expect(screen.queryByRole('button', { name: 'Preview team sizes' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Begin draw' }));
    const drawButton = await screen.findByRole('button', { name: 'Draw a name' });
    expect(fetchAuthAPI).toHaveBeenCalledWith('/api/quiz/abcdef01/team-draw/begin', expect.objectContaining({
      body: JSON.stringify({ roster: ['Ada', 'Bertil', 'Clara'], team_size: 3 }),
    }));
    expect(screen.queryByText('Ada')).toBeNull();
    const teamsPanel = screen.getByRole('region', { name: 'Teams drawn' });
    fireEvent.click(drawButton);
    expect(await screen.findByText('Ada')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Show gifts' }));
    const board = screen.getByRole('region', { name: 'Ada’s gifts' });
    expect(screen.queryByRole('img', { name: 'Quiz signup QR code' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open gift 1' }));
    const firstReveal = await screen.findByRole('dialog', { name: 'Your teammate' });
    expect(firstReveal).toHaveClass('draw-opening-ribbon');
    expect(firstReveal).toHaveTextContent('Bertil');
    expect(screen.getByRole('button', { name: 'Open gift 2' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('button', { name: 'Open gift 2' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Open gift 2' }));
    const secondReveal = await screen.findByRole('dialog', { name: 'Your teammate' });
    expect(secondReveal).toHaveClass('draw-opening-paper');
    expect(secondReveal).toHaveTextContent('Clara');
    expect(screen.queryByText('Ada, Bertil, Clara')).not.toBeInTheDocument();
    expect(screen.getAllByText('Clara')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByText('Ada, Bertil, Clara')).toBeVisible();
    expect(screen.getByRole('region', { name: 'Ada’s gifts' })).toBe(board);
    expect(screen.getByRole('region', { name: 'Teams drawn' })).toBe(teamsPanel);
    fireEvent.click(screen.getByRole('button', { name: 'Show join QR' }));
    expect(await screen.findByRole('img', { name: 'Quiz signup QR code' })).toBeVisible();
    expect(screen.queryByText('23456789')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Team 1' })).toHaveAttribute(
      'href', window.location.origin + '/join/abcdef01?team=1',
    );
    expect(screen.getByRole('button', { name: 'Start quiz' })).toBeDisabled();
    expect(QRCode.toCanvas).toHaveBeenLastCalledWith(
      expect.any(HTMLCanvasElement), window.location.origin + '/join/abcdef01', expect.anything(),
    );
  } finally {
    window.matchMedia = originalMatchMedia;
  }
});

test.each(['', '?team=2'])('a team joins by number and keeps its device token (%s)', async (query) => {
  const originalCrypto = Object.getOwnPropertyDescriptor(window, 'crypto');
  Object.defineProperty(window, 'crypto', { value: webcrypto, configurable: true });
  const quizId = '12345678';
  const oldUrl = window.location.href;
  window.history.replaceState({}, '', '/join/' + quizId + query);
  const player = { mode: 'team', quiz_id: quizId, player_id: 'fixture-team', username: 'Snowflakes', started: false };
  fetchAPI.mockImplementation(async path => reply(
    path.endsWith('/check') ? { mode: 'team', signup_open: true, team_numbers: [1, 2] } : player
  ));
  const onJoinSuccess = jest.fn();
  try {
    render(<JoinPage quizId={quizId} onJoinSuccess={onJoinSuccess} />);
    const team = await screen.findByLabelText('Your team');
    expect(team).toHaveValue(query ? '2' : '');
    if (!query) fireEvent.change(team, { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Team name'), { target: { value: 'Snowflakes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join as a team' }));
    await waitFor(() => expect(onJoinSuccess).toHaveBeenCalledTimes(1));
    const session = readTeamSession(quizId);
    expect(session.player).toEqual(player);
    expect(session.token).toMatch(/^[a-f0-9]{64}$/);
    expect(fetchAPI).toHaveBeenCalledWith('/api/quiz/' + quizId + '/team-join', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ 'X-Team-Token': session.token }),
      body: JSON.stringify({ team_name: 'Snowflakes', team_number: 2 }),
    }));
  } finally {
    window.history.replaceState({}, '', oldUrl);
    if (originalCrypto) Object.defineProperty(window, 'crypto', originalCrypto);
    else delete window.crypto;
  }
});
