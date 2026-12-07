import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import './QuizPlayerCount.css';

export default function QuizPlayerCount({ count, names, countOnly = false }) {
  const [openedBy, setOpenedBy] = useState(null);
  const wrapper = useRef(null);
  const list = useRef(null);
  const button = useRef(null);
  const listId = useId();
  const label = `${count} ${count === 1 ? 'player' : 'players'}`;
  const displayCount = countOnly ? count : label;
  const open = openedBy !== null;

  useLayoutEffect(() => {
    if (!open) return;
    const positionList = () => {
      if (!wrapper.current || !list.current) return;
      const { left } = wrapper.current.getBoundingClientRect();
      const viewportWidth = document.documentElement.clientWidth;
      const rightOverflow = left + list.current.offsetWidth - viewportWidth + 12;
      list.current.style.left = `${-Math.max(0, rightOverflow)}px`;
    };
    positionList();
    window.addEventListener('resize', positionList);
    return () => window.removeEventListener('resize', positionList);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const closeOutside = event => {
      if (!wrapper.current?.contains(event.target)) setOpenedBy(null);
    };
    const closeOnEscape = event => {
      if (event.key !== 'Escape') return;
      if (list.current?.contains(document.activeElement)) button.current?.focus();
      setOpenedBy(null);
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);

  if (!names?.length) return <span>{displayCount}</span>;

  return (
    <div className="quiz-player-count" ref={wrapper}
      onPointerEnter={event => {
        if (event.pointerType === 'mouse') setOpenedBy(current => current || 'hover');
      }}
      onPointerLeave={() => setOpenedBy(current => current === 'hover' ? null : current)}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpenedBy(null);
      }}>
      <button ref={button} type="button" className="quiz-player-count-button"
        aria-label={label} aria-controls={listId} aria-expanded={open}
        onClick={() => setOpenedBy(current => current === 'button' ? null : 'button')}>
        {displayCount}
      </button>
      <ul className="quiz-player-names" ref={list} id={listId} hidden={!open}
        tabIndex={open ? 0 : -1} aria-label="Player names">
        {names.map((name, index) => <li key={index}>{name}</li>)}
      </ul>
    </div>
  );
}
