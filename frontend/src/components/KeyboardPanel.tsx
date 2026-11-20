import { useEffect, useMemo, useState } from 'react';
import { HeldKeys, comboText, shiftedChar, type KeySink, type Modifier } from '../hotkeys';
import { LAYOUTS, NO_STICKY, PAGES, activeModifiers, afterKey, parsePage, tapModifier, type KeyCell, type PageId, type Sticky } from '../keyboard';

const PAGE_KEY = 'msb.viewer.keyboardPage';

function loadPage(): PageId {
  try {
    return parsePage(localStorage.getItem(PAGE_KEY));
  } catch {
    return 'abc';
  }
}

/**
 * Keyboard drawn by the dashboard instead of the phone's own keyboard. A key
 * goes down when the finger touches it and up when the finger lifts, so keys
 * can be held (walking with the arrows) and several can be held at once.
 * Ctrl/Alt/Shift are sticky: one tap for the next key, two taps to lock.
 */
export function KeyboardPanel({ getRfb }: { getRfb: () => KeySink | null }) {
  const held = useMemo(() => new HeldKeys(getRfb), [getRfb]);
  const [page, setPage] = useState<PageId>(loadPage);
  const [sticky, setSticky] = useState<Sticky>(NO_STICKY);
  const [down, setDown] = useState<Record<string, string>>({});

  // Never leave a key stuck down on the remote side.
  useEffect(() => {
    const release = () => {
      held.releaseAll();
      setDown({});
    };
    const onVisibility = () => document.hidden && release();
    window.addEventListener('blur', release);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('blur', release);
      document.removeEventListener('visibilitychange', onVisibility);
      held.releaseAll();
    };
  }, [held]);

  const choosePage = (p: PageId) => {
    setPage(p);
    try {
      localStorage.setItem(PAGE_KEY, p);
    } catch {
      /* storage unavailable */
    }
  };

  const press = (id: string, key: string) => {
    if (!held.down(id, [...activeModifiers(sticky), key])) return;
    setDown((d) => ({ ...d, [id]: key }));
    setSticky(afterKey);
  };
  const release = (id: string) => {
    held.up(id);
    setDown((d) => {
      if (!(id in d)) return d;
      const next = { ...d };
      delete next[id];
      return next;
    });
  };
  const pressedKeys = new Set(Object.values(down));
  const shifted = sticky.Shift !== 0;

  const cell = (c: KeyCell, i: number) => {
    if ('gap' in c) return <span key={i} className="kb-gap" style={{ flexGrow: c.gap }} aria-hidden="true" />;
    if ('mod' in c) {
      const s = sticky[c.mod];
      return (
        <button
          key={i}
          type="button"
          className={`kb-key kb-mod${s === 1 ? ' kb-sticky' : ''}${s === 2 ? ' kb-locked' : ''}`}
          style={c.grow ? { flexGrow: c.grow } : undefined}
          aria-pressed={s !== 0}
          aria-label={`${modName(c.mod)}${s === 2 ? ' (terkunci)' : ''}`}
          onClick={() => setSticky((st) => tapModifier(st, c.mod))}
          onContextMenu={(e) => e.preventDefault()}
        >
          {c.label}
        </button>
      );
    }
    const up = shiftedChar(c.key);
    const isLetter = /^[A-Z]$/.test(c.key);
    const base = c.label ?? (isLetter ? c.key.toLowerCase() : comboText([c.key]));
    // Shift on: the key shows what it will type; its plain character moves to the corner
    const label = shifted && up ? up : base;
    const sub = isLetter || !up ? null : shifted ? base : up;
    return (
      <button
        key={i}
        type="button"
        className={`kb-key${c.key === 'Space' ? ' kb-space' : label.length > 2 ? ' kb-word' : ''}${pressedKeys.has(c.key) ? ' kb-down' : ''}`}
        style={c.grow ? { flexGrow: c.grow } : undefined}
        aria-label={c.key === 'Space' ? 'Spasi' : label}
        data-key={c.key}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          press(`p${e.pointerId}`, c.key);
        }}
        onPointerUp={(e) => release(`p${e.pointerId}`)}
        onPointerCancel={(e) => release(`p${e.pointerId}`)}
        onLostPointerCapture={(e) => release(`p${e.pointerId}`)}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
            e.preventDefault();
            press('kbd', c.key);
          }
        }}
        onKeyUp={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            release('kbd');
          }
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        {label}
        {sub && (
          <span className="kb-sub" aria-hidden="true">
            {sub}
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="kb" data-testid="keyboard" role="group" aria-label="Keyboard">
      <div className="kb-head">
        <div className="kb-pages" role="tablist" aria-label="Halaman keyboard">
          {PAGES.map((p) => (
            <button key={p.id} type="button" role="tab" aria-selected={page === p.id} onClick={() => choosePage(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
        <span className="kb-hint">US QWERTY</span>
      </div>
      {LAYOUTS[page].map((row, r) => (
        <div key={`${page}-${r}`} className="kb-row">
          {row.map(cell)}
        </div>
      ))}
      <p className="kb-help">Label kecil = karakter dengan Shift. Shift, Ctrl, Alt: ketuk sekali untuk tombol berikutnya, dua kali untuk mengunci. Tekan lama = tombol ditahan.</p>
    </div>
  );
}

function modName(m: Modifier): string {
  return m === 'Control' ? 'Ctrl' : m;
}
