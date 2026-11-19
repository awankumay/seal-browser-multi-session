import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type RFB from '@novnc/novnc';
import { DEFAULT_HOTKEYS, HeldKeys, MAIN_KEYS, MAX_HOTKEYS, MODIFIERS, comboText, makeHotkey, parseHotkeys, sendHotkey, type Hotkey, type Modifier } from '../hotkeys';
import { MacroButtons } from './MacroButtons';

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
 * "Tombol Pintas": a row of labelled shortcut buttons under the viewer. One
 * press sends one key or one combination to this session only; a button in
 * hold mode keeps its keys down while the finger stays on it. There is no
 * repeat, timer, sequence, recording or "send to all sessions" (see
 * docs/security.md, "Automation policy").
 */
export function HotkeyBar({
  getRfb,
  sessionLabel,
  disabled,
  compact = false,
}: {
  getRfb: () => RFB | null;
  sessionLabel: string;
  disabled: boolean;
  /** Game mode: buttons only, no status line and no editing. */
  compact?: boolean;
}) {
  const [list, setList] = useState<Hotkey[]>(load);
  const [editing, setEditing] = useState(false);
  const [armed, setArmed] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const lastPress = useRef(0);
  const held = useMemo(() => new HeldKeys(getRfb), [getRfb]);
  const [holding, setHolding] = useState<string | null>(null);

  useEffect(() => {
    const release = () => {
      held.releaseAll();
      setHolding(null);
    };
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('blur', release);
      held.releaseAll();
    };
  }, [held]);

  const holdDown = (h: Hotkey, pointerId: number) => {
    if (!held.down(`p${pointerId}`, h.keys)) return;
    setHolding(h.id);
    setStatus(`Menahan ${comboText(h.keys)} di ${sessionLabel}.`);
  };
  const holdUp = (pointerId: number) => {
    held.up(`p${pointerId}`);
    setHolding(null);
  };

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
        setStatus(`Tekan ${h.label} sekali lagi untuk mengirim ${comboText(h.keys)}.`);
        return;
      }
      setArmed(null);
      const rfb = getRfb();
      if (!rfb) return;
      sendHotkey(rfb, h.keys);
      setStatus(`${comboText(h.keys)} terkirim ke ${sessionLabel}.`);
    },
    [armed, getRfb, sessionLabel],
  );

  return (
    <div className={`hotkeys${compact ? ' hotkeys-compact' : ''}`} role="toolbar" aria-label="Tombol Pintas">
      <div className="hotkeys-row">
        {list.map((h) => (
          <button
            key={h.id}
            type="button"
            className={`hotkey${h.confirmTwice ? ' hotkey-risky' : ''}${armed === h.id ? ' hotkey-armed' : ''}${h.hold ? ' hotkey-hold' : ''}${holding === h.id ? ' hotkey-held' : ''}`}
            disabled={disabled && !editing}
            title={editing ? `Hapus ${h.label}` : `${h.hold ? 'Tahan' : 'Kirim'} ${comboText(h.keys)}${h.confirmTwice ? ' (ketuk 2x)' : ''}`}
            aria-label={editing ? `Hapus ${h.label}` : h.label}
            onPointerDown={(e) => {
              if (editing || !h.hold) return;
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              holdDown(h, e.pointerId);
            }}
            onPointerUp={(e) => h.hold && holdUp(e.pointerId)}
            onPointerCancel={(e) => h.hold && holdUp(e.pointerId)}
            onLostPointerCapture={(e) => h.hold && holdUp(e.pointerId)}
            onContextMenu={(e) => h.hold && e.preventDefault()}
            onClick={(e) => {
              if (editing) update(list.filter((x) => x.id !== h.id));
              // a hold button is driven by the pointer; a keyboard activation (detail 0) taps it once
              else if (!h.hold || e.detail === 0) press(h);
            }}
          >
            <span>{h.label}</span>
            <small>
              {editing
                ? '✕ hapus'
                : armed === h.id
                  ? 'tekan lagi'
                  : [h.label === comboText(h.keys) ? (h.confirmTwice ? 'ketuk 2x' : '') : comboText(h.keys), h.hold ? 'tahan' : ''].filter(Boolean).join(' · ')}
            </small>
          </button>
        ))}
        <MacroButtons getRfb={getRfb} editing={editing} disabled={disabled} sessionLabel={sessionLabel} onStatus={setStatus} />
        {!compact && (
          <button type="button" className="hotkey hotkey-edit" aria-pressed={editing} onClick={() => setEditing((v) => !v)}>
            <span>{editing ? 'Selesai' : 'Ubah'}</span>
          </button>
        )}
      </div>
      {compact ? (
        <span className="sr-only" aria-live="polite">
          {status}
        </span>
      ) : editing ? (
        <HotkeyForm
          full={list.length >= MAX_HOTKEYS}
          onAdd={(h) => update([...list, h])}
          onReset={() => update(DEFAULT_HOTKEYS)}
        />
      ) : (
        <div className="hotkeys-status small muted" aria-live="polite">
          {status || 'Satu tekan mengirim satu tombol atau kombinasi ke sesi ini saja.'}
        </div>
      )}
    </div>
  );
}

function HotkeyForm({ full, onAdd, onReset }: { full: boolean; onAdd: (h: Hotkey) => void; onReset: () => void }) {
  const [label, setLabel] = useState('');
  const [mods, setMods] = useState<Modifier[]>([]);
  const [keys, setKeys] = useState(['Escape', '', '']);
  const [hold, setHold] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mains = keys.filter((k) => k !== '');
  const combo = comboText([...MODIFIERS.filter((m) => mods.includes(m)), ...mains]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const h = makeHotkey(label, mods, keys, { hold });
    if (typeof h === 'string') return setError(h);
    onAdd(h);
    setLabel('');
    setMods([]);
    setKeys(['Escape', '', '']);
    setHold(false);
    setError(null);
  };

  return (
    <form className="hotkeys-form" onSubmit={submit}>
      <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={16} placeholder="Label (opsional)" aria-label="Label tombol pintas" />
      {MODIFIERS.map((m) => (
        <label key={m} className="checkbox hotkeys-mod">
          <input type="checkbox" checked={mods.includes(m)} onChange={(e) => setMods(e.target.checked ? [...mods, m] : mods.filter((x) => x !== m))} />
          {m === 'Control' ? 'Ctrl' : m}
        </label>
      ))}
      {keys.map((k, i) => (
        <select
          key={i}
          value={k}
          onChange={(e) => setKeys(keys.map((x, j) => (j === i ? e.target.value : x)))}
          aria-label={i === 0 ? 'Tombol' : `Tombol ${i + 1}`}
        >
          {i > 0 && <option value="">{`+ tombol ${i + 1} (opsional)`}</option>}
          {MAIN_KEYS.map((name) => (
            <option key={name} value={name}>
              {comboText([name])}
            </option>
          ))}
        </select>
      ))}
      <label className="checkbox hotkeys-mod" title="Tombol tetap ditekan selama jari menahan tombol">
        <input type="checkbox" checked={hold} onChange={(e) => setHold(e.target.checked)} />
        Tahan
      </label>
      <button type="submit" className="btn btn-small btn-primary" disabled={full}>
        Tambah {combo}
      </button>
      <button type="button" className="btn btn-small" onClick={onReset}>
        Kembalikan bawaan
      </button>
      <span className="small muted">
        {error ?? (full ? `Maksimal ${MAX_HOTKEYS} tombol.` : 'Tombol dalam satu pintas ditekan bersamaan. Tahan = tetap ditekan selama jari menahan tombol. Ulangan, timer, dan urutan tombol tidak tersedia.')}
      </span>
    </form>
  );
}
