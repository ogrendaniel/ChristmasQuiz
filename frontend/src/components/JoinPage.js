import React, { useEffect, useState } from 'react';
import { API_URL, fetchAPI } from '../config';
import { getTeamToken, saveTeamSession } from '../teamSession';
import { ChristmasLobby } from './WaitingRoom';

function JoinPage({ quizId, onJoinSuccess }) {
  const [name, setName] = useState('');
  const [teamNumber, setTeamNumber] = useState(() => new URLSearchParams(window.location.search).get('team') || '');
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [joining, setJoining] = useState(false);
  const base = API_URL + '/api/quiz/' + quizId;
  const teamMode = status?.mode === 'team';
  const teamNumbers = status?.team_numbers ?? [];
  const selectedTeam = teamNumbers.some(number => String(number) === teamNumber) ? teamNumber : '';

  useEffect(() => {
    const controller = new AbortController();
    async function check() {
      try {
        const response = await fetchAPI(base + '/check', { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 404) {
          setStatus({ missing: true });
        } else if (response.ok) {
          const quiz = await response.json();
          if (!controller.signal.aborted) setStatus(quiz);
        } else {
          setStatus(current => current || { unavailable: true });
        }
      } catch {
        if (!controller.signal.aborted) setStatus(current => current || { unavailable: true });
      }
    }
    const timer = setInterval(check, 2000);
    check();
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [base]);

  async function join(event) {
    event.preventDefault();
    if (joining || !name.trim() || (teamMode && !selectedTeam)) return;
    setJoining(true);
    setError('');
    try {
      const teamToken = teamMode ? getTeamToken(quizId) : null;
      const response = await fetchAPI(base + (teamMode ? '/team-join' : '/join'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(teamToken ? { 'X-Team-Token': teamToken } : {}),
        },
        body: JSON.stringify(teamMode
          ? { team_name: name.trim(), team_number: Number(selectedTeam) }
          : { username: name.trim() }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : 'Could not join this quiz.');
      if (teamMode) saveTeamSession(data, teamToken);
      onJoinSuccess(teamMode ? { ...data, teamToken } : data);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setJoining(false);
    }
  }

  return (
    <ChristmasLobby compact>
      <section className="lobby-panel lobby-welcome">
        <span className="lobby-welcome-star" aria-hidden="true">✦</span>
        <h1>{teamMode ? 'Join your team' : 'Join Christmas Quiz'}</h1>
        {!status && <p role="status">Finding the quiz…</p>}
        {status?.missing && <p>Quiz not found. Check the link with your organizer.</p>}
        {status?.unavailable && <p role="status">Could not reach the quiz. Retrying…</p>}
        {teamMode && !status.signup_open && <p role="status">The team draw is underway. Signup opens after the last gift.</p>}
        {status && !status.missing && !status.unavailable && (!teamMode || status.signup_open) && (
          <form className="lobby-setup lobby-join-form" onSubmit={join}>
            {teamMode && (
              <>
                <label htmlFor="lobby-team-number">Your team</label>
                <select id="lobby-team-number" value={selectedTeam} required onChange={event => setTeamNumber(event.target.value)}>
                  <option value="">Choose your team</option>
                  {teamNumbers.map(number => <option key={number} value={number}>Team {number}</option>)}
                </select>
              </>
            )}
            <label htmlFor="lobby-player-name">{teamMode ? 'Team name' : 'Your name'}</label>
            <input id="lobby-player-name" value={name} maxLength={teamMode ? 40 : 20} required
              onChange={event => setName(event.target.value)} />
            {error && <p className="lobby-error" role="alert">{error}</p>}
            <button type="submit" className="lobby-button lobby-primary"
              disabled={joining || !name.trim() || (teamMode && !selectedTeam)}>
              {joining ? 'Joining…' : (teamMode ? 'Join as a team' : 'Join quiz')}
            </button>
          </form>
        )}
      </section>
    </ChristmasLobby>
  );
}

export default JoinPage;
