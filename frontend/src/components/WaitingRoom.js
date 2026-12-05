import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import './WaitingRoom.css';
import { API_URL, fetchAPI, fetchAuthAPI } from '../config';
import TeamDrawStage, { TeamList } from './TeamDrawStage';

export function ChristmasLobby({ children, compact = false }) {
  return (
    <main className={compact ? 'christmas-lobby christmas-lobby-compact' : 'christmas-lobby'}>
      <div className="christmas-lobby-shell">{children}</div>
    </main>
  );
}

function JoinCard({ url, teamMode }) {
  const canvas = useRef(null);
  const linkInput = useRef(null);
  const [qrError, setQrError] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let current = true;
    QRCode.toCanvas(canvas.current, url, { width: 240, margin: 4, errorCorrectionLevel: 'M' })
      .catch(() => { if (current) setQrError(true); });
    return () => { current = false; };
  }, [url]);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      linkInput.current.select();
      setCopied(document.execCommand?.('copy') === true);
    }
  }

  return (
    <section className="lobby-panel lobby-join" aria-labelledby="share-join">
      <h2 id="share-join">{teamMode ? 'Scan to name your team' : 'Scan to join'}</h2>
      <canvas ref={canvas} role="img" aria-label="Quiz signup QR code" hidden={qrError} />
      {teamMode && <p>One phone per team. Select your team after scanning.</p>}
      <div className="lobby-link">
        <input ref={linkInput} aria-label="Quiz join link" value={url} readOnly onFocus={event => event.target.select()} />
        <button type="button" className="lobby-button" onClick={copyLink}>{copied ? 'Copied' : 'Copy link'}</button>
      </div>
    </section>
  );
}

function TeamSetup({ draw, request, pending }) {
  const savedRoster = draw.roster.join('\n');
  const [roster, setRoster] = useState(savedRoster);
  const [teamSize, setTeamSize] = useState(String(draw.team_size));
  const names = roster.split(/\r?\n/).map(name => name.trim()).filter(Boolean);
  const valid = names.length >= 2 && Number.isInteger(Number(teamSize)) && Number(teamSize) >= 2;

  function beginDraw(event) {
    event.preventDefault();
    request('/begin', 'POST', { roster: names, team_size: Number(teamSize) });
  }

  return (
    <form className="lobby-panel lobby-setup" onSubmit={beginDraw}>
      <h2>Team draw</h2>
      <label htmlFor="lobby-roster">Who’s playing? <small>One name per line</small></label>
      <textarea id="lobby-roster" rows="7" value={roster} onChange={event => setRoster(event.target.value)} />
      <label htmlFor="lobby-team-size">Target team size</label>
      <input id="lobby-team-size" type="number" min="2" step="1" value={teamSize} onChange={event => setTeamSize(event.target.value)} />
      <div className="lobby-actions">
        <button className="lobby-button lobby-primary" type="submit" disabled={pending || !valid}>Begin draw</button>
      </div>
    </form>
  );
}

function WaitingRoom({ quizData, onStartQuiz }) {
  const [players, setPlayers] = useState([]);
  const [draw, setDraw] = useState(null);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const revision = useRef(0);
  const base = API_URL + '/api/quiz/' + quizData.quiz_id;
  const drawPath = base + '/team-draw';
  const joinUrl = new URL('/join/' + quizData.quiz_id, window.location.origin).href;

  useEffect(() => {
    const controller = new AbortController();
    let fetching = false;
    async function refresh() {
      if (fetching || inFlight.current) return;
      const version = revision.current;
      fetching = true;
      try {
        const responses = await Promise.all([
          fetchAuthAPI(drawPath, { signal: controller.signal }),
          fetchAPI(base + '/players', { signal: controller.signal }),
        ]);
        if (responses.some(response => !response.ok)) throw new Error('Could not load the waiting room.');
        const [drawData, playerData] = await Promise.all(responses.map(response => response.json()));
        if (controller.signal.aborted || version !== revision.current) return;
        setDraw(drawData);
        setPlayers(playerData.players);
        setLoadError('');
      } catch (failure) {
        if (!controller.signal.aborted && version === revision.current) {
          setLoadError(failure.message);
        }
      } finally {
        fetching = false;
      }
    }

    refresh();
    const timer = setInterval(refresh, 2000);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [base, drawPath]);

  async function submit(path, method, data, onSuccess) {
    if (inFlight.current) return;
    inFlight.current = true;
    revision.current += 1;
    setPending(true);
    setError('');
    try {
      const response = await fetchAuthAPI(path, { method, body: data ? JSON.stringify(data) : undefined });
      const result = await response.json();
      if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : 'That action could not be completed.');
      onSuccess(result);
      return result;
    } catch (failure) {
      setError(failure.message);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  const request = (suffix, method, data) => submit(drawPath + suffix, method, data, setDraw);
  const teamMode = draw?.mode === 'team';
  const canChooseMode = draw && (teamMode ? draw.stage === 'draft' : players.length === 0);
  const canStart = teamMode
    ? draw.stage === 'join' && draw.teams.length > 0 && draw.teams.every(team => team.name)
    : players.length > 0;

  return (
    <ChristmasLobby>
      <header className="lobby-heading">
        <span aria-hidden="true">✦</span>
        <h1>Christmas Quiz</h1>
        <span aria-hidden="true">✦</span>
      </header>
      <div className="lobby-modes">
        <a className="lobby-button lobby-host-link" href={'/host/' + quizData.quiz_id + '/control'}
          target="_blank" rel="noopener noreferrer">Host controls</a>
      </div>
      {canChooseMode && (
        <div className="lobby-modes" role="group" aria-label="Quiz signup mode">
          <button type="button" className="lobby-button" aria-pressed={!teamMode} disabled={pending}
            onClick={() => teamMode && request('', 'DELETE')}>Solo</button>
          <button type="button" className="lobby-button" aria-pressed={teamMode} disabled={pending}
            onClick={() => !teamMode && request('', 'PUT', { roster: [], team_size: 2 })}>Team draw</button>
        </div>
      )}
      {(error || loadError) && <p className="lobby-error" role="alert">{error || loadError}</p>}
      {!draw && !loadError && <p className="lobby-loading" role="status">Loading the waiting room…</p>}
      {draw && !teamMode && (
        <div className="lobby-columns">
          <JoinCard url={joinUrl} />
          <section className="lobby-panel">
            <h2>Players ready <span>{players.length}</span></h2>
            {players.length ? (
              <ul className="lobby-player-list">{players.map(player => <li key={player.player_id}>{player.username}</li>)}</ul>
            ) : <p>Waiting for players to join.</p>}
          </section>
        </div>
      )}
      {teamMode && draw.stage === 'draft' && <TeamSetup draw={draw} request={request} pending={pending} />}
      {teamMode && draw.stage === 'draw' && (
        <TeamDrawStage key={draw.turn.id} turn={draw.turn} teamSizes={draw.sizes} teams={draw.teams}
          request={request} pending={pending} />
      )}
      {teamMode && draw.stage === 'join' && (
        <div className="lobby-columns">
          <JoinCard url={joinUrl} teamMode />
          <TeamList teams={draw.teams} joinUrl={joinUrl} />
        </div>
      )}
      {draw && (!teamMode || draw.stage === 'join') && (
        <div className="lobby-start">
          <button className="lobby-button lobby-primary" type="button" disabled={pending || !canStart}
            onClick={() => submit(base + '/start', 'POST', undefined, onStartQuiz)}>Start quiz</button>
        </div>
      )}
    </ChristmasLobby>
  );
}

export function PlayerWaitingRoom({ playerData, onQuizStart }) {
  const quizId = playerData.quiz_id;
  useEffect(() => {
    const controller = new AbortController();
    async function check() {
      try {
        const response = await fetchAPI(API_URL + '/api/quiz/' + quizId + '/check', { signal: controller.signal });
        if (response.ok && (await response.json()).started && !controller.signal.aborted) {
          controller.abort();
          onQuizStart();
        }
      } catch {
        // A temporary connection failure will be retried on the next poll.
      }
    }
    const timer = setInterval(check, 2000);
    check();
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [quizId, onQuizStart]);

  return (
    <ChristmasLobby compact>
      <section className="lobby-panel lobby-welcome">
        <span className="lobby-welcome-star" aria-hidden="true">✦</span>
        <h1>{playerData.username}</h1>
        <p role="status">You’re in. Waiting for the organizer to start.</p>
      </section>
    </ChristmasLobby>
  );
}

export default WaitingRoom;
