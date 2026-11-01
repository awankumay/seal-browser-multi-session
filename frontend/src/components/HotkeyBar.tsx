import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { DEFAULT_HOTKEYS, MAIN_KEYS, MAX_HOTKEYS, MODIFIERS, comboText, makeHotkey, parseHotkeys, sendHotkey, type Hotkey, type KeySink, type Modifier } from '../hotkeys';

const STORAGE_KEY = 'msb.viewer.hotkeys';
const SECOND_PRESS_MS = 2000;
const MIN_GAP_MS = 150;

function load(): Hotkey[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw !== null) return parseHotkeys(JSON.parse(raw)) ?? DEFAULT_HOTKEYS;
  } catch {
    /* storage unavailable or corrupt */
  }
  return DEFAULT_HOTKEYS;
}

function save(list: Hotkey[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    /* storage unavailable */
  }
}

/**
 * A row of on-screen key buttons under the viewer. One press sends one key or
 * one combination to this session only; there is no repeat, timer, sequence
 * or "send to all sessions" (see docs/security.md, "Automation policy").
 */
export function HotkeyBar({ getRfb, sessionLabel, disabled }: { getRfb: () => KeySink | null; sessionLabel: string; disabled: boolean }) {
  const [list, setList] = useState<Hotkey[]>(load);
  const [editing, setEditing] = useState(false);
  const [armed, setArmed] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const lastPress = useRef(0);

  const update = (next: Hotkey[]) => {
    setList(next);
    save(next);
  };

  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(null), SECOND_PRESS_MS);
    return () => clearTimeout(t);
  }, [armed]);

  const press = useCallback(
    (h: Hotkey) => {
      const now = Date.now();
      // a touch can fire twice; never queue presses
      if (now - lastPress.current < MIN_GAP_MS) return;
      lastPress.current = now;
      if (h.confirmTwice && armed !== h.id) {
        setArmed(h.id);
        setStatus(`Press ${h.label} again to send ${comboText(h.keys)}.`);
        return;
      }
      setArmed(null);
      const rfb = getRfb();
      if (!rfb) return;
      sendHotkey(rfb, h.keys);
      setStatus(`Sent ${comboText(h.keys)} to ${sessionLabel}.`);
    },
    [armed, getRfb, sessionLabel],
  );

  return (
    <div className="hotkeys" role="toolbar" aria-label="Hotkeys">
      <div className="hotkeys-row">
        {list.map((h) => (
          <button
            key={h.id}
            type="button"
            className={`hotkey${h.confirmTwice ? ' hotkey-risky' : ''}${armed === h.id ? ' hotkey-armed' : ''}`}
            disabled={disabled && !editing}
            title={editing ? `Remove ${h.label}` : `Send ${comboText(h.keys)}${h.confirmTwice ? ' (press twice)' : ''}`}
            aria-label={editing ? `Remove ${h.label}` : h.label}
            onClick={() => (editing ? update(list.filter((x) => x.id !== h.id)) : press(h))}
          >
            <span>{h.label}</span>
            <small>{editing ? '✕ remove' : armed === h.id ? 'press again' : h.label === comboText(h.keys) ? (h.confirmTwice ? 'press 2×' : '') : comboText(h.keys)}</small>
          </button>
        ))}
        <button type="button" className="hotkey hotkey-edit" aria-pressed={editing} onClick={() => setEditing((v) => !v)}>
          <span>{editing ? 'Done' : 'Edit'}</span>
        </button>
      </div>
      {editing ? (
        <HotkeyForm
          full={list.length >= MAX_HOTKEYS}
          onAdd={(h) => update([...list, h])}
          onReset={() => update(DEFAULT_HOTKEYS)}
        />
      ) : (
        <div className="hotkeys-status small muted" aria-live="polite">
          {status || 'One press sends one key to this session only.'}
        </div>
      )}
    </div>
  );
}

function HotkeyForm({ full, onAdd, onReset }: { full: boolean; onAdd: (h: Hotkey) => void; onReset: () => void }) {
  const [label, setLabel] = useState('');
  const [mods, setMods] = useState<Modifier[]>([]);
  const [key, setKey] = useState('Escape');
  const [error, setError] = useState<string | null>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const h = makeHotkey(label, mods, key);
    if (typeof h === 'string') return setError(h);
    onAdd(h);
    setLabel('');
    setMods([]);
    setError(null);
  };

  return (
    <form className="hotkeys-form" onSubmit={submit}>
      <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={16} placeholder="Label (optional)" aria-label="Hotkey label" />
      {MODIFIERS.map((m) => (
        <label key={m} className="checkbox hotkeys-mod">
          <input type="checkbox" checked={mods.includes(m)} onChange={(e) => setMods(e.target.checked ? [...mods, m] : mods.filter((x) => x !== m))} />
          {m === 'Control' ? 'Ctrl' : m}
        </label>
      ))}
      <select value={key} onChange={(e) => setKey(e.target.value)} aria-label="Key">
        {MAIN_KEYS.map((k) => (
          <option key={k} value={k}>
            {comboText([k])}
          </option>
        ))}
      </select>
      <button type="submit" className="btn btn-small btn-primary" disabled={full}>
        Add {comboText([...MODIFIERS.filter((m) => mods.includes(m)), key])}
      </button>
      <button type="button" className="btn btn-small" onClick={onReset}>
        Reset to defaults
      </button>
      <span className="small muted">
        {error ?? (full ? `At most ${MAX_HOTKEYS} buttons.` : 'Each button sends one key or one combination. Repeats, timers and key sequences are not available.')}
      </span>
    </form>
  );
}
