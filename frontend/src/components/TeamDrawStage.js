import { useEffect, useRef, useState } from 'react';
import './TeamDrawStage.css';

const openingStyles = ['ribbon', 'paper', 'snow'];
const openingTime = 1250;

export function TeamList({ teams, joinUrl }) {
  return (
    <section className="lobby-panel lobby-teams" aria-labelledby="lobby-teams-heading">
      <h2 id="lobby-teams-heading">{joinUrl ? 'Teams ready' : 'Teams drawn'}</h2>
      {joinUrl && <p aria-live="polite">{teams.filter(team => team.name).length} of {teams.length} teams joined</p>}
      {!teams.length && <p className="lobby-teams-empty">Finished teams will appear here.</p>}
      <ul className="lobby-team-list">
        {teams.map(team => (
          <li key={team.number}>
            <strong>{joinUrl && !team.name ? (
              <a href={joinUrl + '?team=' + team.number} target="_blank" rel="noopener noreferrer">Team {team.number}</a>
            ) : 'Team ' + team.number}</strong>
            <span>{team.members.join(', ')}</span>
            {team.name && <span>{team.name} · Ready</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function prefersReducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

function useAnimationDone(active, duration) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!active) {
      setDone(false);
      return;
    }
    if (prefersReducedMotion()) {
      setDone(true);
      return;
    }
    const timer = setTimeout(() => setDone(true), duration);
    return () => clearTimeout(timer);
  }, [active, duration]);
  return done;
}

function SantaBag({ picker, drawing, onDraw, onShowGifts, pending, actionRef }) {
  const animationDone = useAnimationDone(drawing, 820);
  const reveal = picker && (!drawing || animationDone);

  useEffect(() => {
    if (reveal) actionRef.current?.focus();
  }, [reveal, actionRef]);

  return (
    <>
      <h2 id="current-picker">Santa’s bag</h2>
      <p>Draw a name to find out who opens the gifts.</p>
      <div className={`draw-bag-stage ${drawing && !reveal ? 'draw-bag-shake' : ''} ${reveal ? 'draw-bag-reveal' : ''}`}>
        <div className="draw-bag" aria-hidden="true">
          <div className="draw-bag-mouth" />
          <div className="draw-bag-body"><span>❄</span></div>
          <div className="draw-bag-tie" />
        </div>
        {reveal && (
          <div className="draw-picker-slip" role="status">
            <span>Opening the gifts</span>
            <strong>{picker}</strong>
          </div>
        )}
      </div>
      <div className="draw-stage-actions">
        {reveal ? (
          <button ref={actionRef} className="lobby-button lobby-primary" type="button" onClick={onShowGifts}>
            Show gifts
          </button>
        ) : (
          <button ref={actionRef} className="lobby-button lobby-primary" type="button" onClick={onDraw}
            disabled={pending || drawing}>{drawing ? 'Drawing…' : 'Draw a name'}</button>
        )}
      </div>
    </>
  );
}

function GiftOpening({ opening, name, onClose }) {
  const dialog = useRef(null);
  const done = useAnimationDone(true, openingTime);
  const revealed = done && name;

  useEffect(() => {
    const element = dialog.current;
    if (typeof element.showModal === 'function') element.showModal();
    else element.setAttribute('open', '');
    return () => {
      if (typeof element.close === 'function' && element.open) element.close();
    };
  }, []);

  return (
    <dialog ref={dialog} className={`draw-opening draw-opening-${opening.style}`}
      aria-labelledby="gift-opening-title" onCancel={event => { event.preventDefault(); onClose(); }}>
      <div className="draw-opening-frame">
        <h2 id="gift-opening-title">{revealed ? 'Your teammate' : 'Unwrapping gift ' + opening.number}</h2>
        <div className="draw-opening-scene">
          <div className="draw-parcel" aria-hidden="true" hidden={Boolean(revealed)}>
            <div className="draw-parcel-box" />
            <div className="draw-wrap draw-wrap-left" />
            <div className="draw-wrap draw-wrap-right" />
            <div className="draw-parcel-lid" />
            <div className="draw-ribbon draw-ribbon-horizontal" />
            <div className="draw-ribbon draw-ribbon-vertical" />
            <div className="draw-bow"><i /><i /></div>
          </div>
          {revealed && (
            <div className="draw-reveal" role="status">
              <div className="draw-burst" aria-hidden="true">
                {Array.from({ length: 10 }, (_, index) => (
                  <span key={index} style={{ '--spark-angle': index * 36 + 'deg' }}>
                    {opening.style === 'snow' ? '❄' : index % 2 ? '✧' : '✦'}
                  </span>
                ))}
              </div>
              <strong className="draw-name-card">{name}</strong>
            </div>
          )}
        </div>
        <div className="draw-stage-actions">
          {revealed && <button className="lobby-button lobby-primary" type="button" onClick={onClose}>Continue</button>}
        </div>
      </div>
    </dialog>
  );
}

export default function TeamDrawStage({ turn, teamSizes, teams, request, pending }) {
  const [showBag, setShowBag] = useState(!turn.picker);
  const [drawing, setDrawing] = useState(false);
  const [opening, setOpening] = useState(null);
  const board = useRef(null);
  const bagAction = useRef(null);
  const moveFocus = useRef(true);
  const openedName = opening && turn.gifts.find(gift => gift.id === opening.giftId)?.name;
  const picksLeft = openedName ? turn.picks_left + 1 : turn.picks_left;
  const visibleTeams = opening ? teams.filter(team => team.number !== turn.number) : teams;

  useEffect(() => {
    if (!pending && !opening && moveFocus.current) {
      const target = showBag ? bagAction.current : board.current?.querySelector(
        '.lobby-gift-wrapped:enabled, .lobby-primary:enabled',
      );
      target?.focus({ preventScroll: true });
      moveFocus.current = false;
    }
  }, [opening, pending, showBag]);

  function act(suffix, data) {
    return request(suffix, 'POST', { turn_id: turn.id, ...data });
  }

  async function drawName() {
    setDrawing(true);
    if (!await act('/picker')) setDrawing(false);
  }

  async function openGift(gift, index) {
    const openedCount = turn.gifts.filter(item => item.name).length;
    const previousGifts = teamSizes.slice(0, turn.number - 1).reduce((total, size) => total + size - 1, 0);
    setOpening({
      giftId: gift.id,
      number: index + 1,
      style: openingStyles[(previousGifts + openedCount) % openingStyles.length],
    });
    if (!await act('/pick', { gift_id: gift.id })) closeOpening();
  }

  function closeOpening() {
    moveFocus.current = true;
    setOpening(null);
  }

  function showGifts() {
    moveFocus.current = true;
    setShowBag(false);
  }

  return (
    <div className="lobby-columns lobby-drawing-columns">
      <section ref={board} className="lobby-panel lobby-draw" aria-labelledby="current-picker">
        <p className="lobby-turn">Team {turn.number} of {teamSizes.length}</p>
        {showBag ? (
          <SantaBag picker={turn.picker} drawing={drawing} onDraw={drawName} onShowGifts={showGifts}
            pending={pending} actionRef={bagAction} />
        ) : (
          <>
            <h2 id="current-picker">{turn.picker}’s gifts</h2>
            <p aria-live="polite">{picksLeft > 0
              ? picksLeft === 1 ? 'Pick a gift' : 'Pick a gift · ' + picksLeft + ' left'
              : 'All gifts opened'}</p>
            <div className="lobby-gifts">
              {turn.gifts.map((gift, index) => gift.name && gift.id !== opening?.giftId ? (
                <div className="lobby-gift lobby-gift-open" key={gift.id}>
                  <span aria-hidden="true">✦</span><strong>{gift.name}</strong>
                </div>
              ) : (
                <button type="button" key={gift.id} className="lobby-gift lobby-gift-wrapped"
                  aria-label={'Open gift ' + (index + 1)} disabled={pending || Boolean(opening) || !picksLeft}
                  onClick={() => openGift(gift, index)}>
                  <span aria-hidden="true">{index + 1}</span>
                </button>
              ))}
            </div>
            <div className="draw-stage-actions">
              {!picksLeft && (
                <button className="lobby-button lobby-primary" type="button" disabled={pending}
                  onClick={() => act('/next')}>{turn.number === teamSizes.length ? 'Show join QR' : 'Next team'}</button>
              )}
            </div>
            {opening && <GiftOpening opening={opening} name={openedName} onClose={closeOpening} />}
          </>
        )}
      </section>
      <TeamList teams={visibleTeams} />
    </div>
  );
}
