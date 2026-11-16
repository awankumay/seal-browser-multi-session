import { useEffect, useRef, useState } from 'react';
import type RFB from '@novnc/novnc';
import { MAX_MACROS, MacroRecorder, makeMacro, macroSummary, parseMacros, playMacro, type Macro, type MacroEvent } from '../macro';
import { rfbSink, tapRfb } from '../macroRfb';

const STORAGE_KEY = 'msb.viewer.macros';

function load(): Macro[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw !== null) return parseMacros(JSON.parse(raw));
  } catch {
    /* storage unavailable or corrupt */
  }
  return [];
}

function save(list: Macro[]): string | null {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    return null;
  } catch {
    return 'Macro tidak bisa disimpan di browser ini (penyimpanan penuh atau diblokir).';
  }
}

/**
 * Macro buttons inside the Tombol Pintas row: ● Rekam captures what the viewer
 * sends to this session, ▶ plays one recording back once. Stored per device.
 */
export function MacroButtons({
  getRfb,
  editing,
  disabled,
  sessionLabel,
  onStatus,
}: {
  getRfb: () => RFB | null;
  editing: boolean;
  disabled: boolean;
  sessionLabel: string;
  onStatus: (text: string) => void;
}) {
  const [list, setList] = useState<Macro[]>(load);
  const [recording, setRecording] = useState<{ count: number; secs: number } | null>(null);
  const [draft, setDraft] = useState<MacroEvent[] | null>(null);
  const [name, setName] = useState('');
  const [playing, setPlaying] = useState<string | null>(null);
  const recRef = useRef<{ rec: MacroRecorder; untap: () => void; tick: ReturnType<typeof setInterval> } | null>(null);
  const playRef = useRef<AbortController | null>(null);

  const stopRecording = () => {
    const cur = recRef.current;
    if (!cur) return;
    recRef.current = null;
    clearInterval(cur.tick);
    cur.untap();
    setRecording(null);
    if (cur.rec.events.length === 0) {
      onStatus('Tidak ada aksi yang terekam.');
      return;
    }
    setDraft(cur.rec.events);
    setName('');
    onStatus(`Terekam: ${macroSummary({ events: cur.rec.events })}. Beri nama lalu Simpan.`);
  };

  const startRecording = () => {
    const rfb = getRfb();
    if (!rfb) return;
    const rec = new MacroRecorder();
    const untap = tapRfb(rfb, rec);
    const tick = setInterval(() => {
      setRecording({ count: rec.events.length, secs: Math.floor(rec.elapsed() / 1000) });
      if (rec.full) stopRecording();
    }, 250);
    recRef.current = { rec, untap, tick };
    setRecording({ count: 0, secs: 0 });
    onStatus(`Merekam aksi ke ${sessionLabel}… lakukan gerakan di trackpad / keyboard, lalu tekan ■ Selesai.`);
  };

  // Stop recording and playback when the bar goes away or the connection drops.
  useEffect(
    () => () => {
      const cur = recRef.current;
      if (cur) {
        clearInterval(cur.tick);
        cur.untap();
      }
      playRef.current?.abort();
    },
    [],
  );
  useEffect(() => {
    if (!disabled) return;
    playRef.current?.abort();
    if (recRef.current) stopRecording();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled]);

  const update = (next: Macro[]) => {
    setList(next);
    const err = save(next);
    if (err) onStatus(err);
  };

  const keep = () => {
    if (!draft) return;
    const m = makeMacro(name, draft, list.length + 1);
    if (typeof m === 'string') return onStatus(m);
    update([...list, m]);
    setDraft(null);
    onStatus(`Macro “${m.label}” disimpan. Satu tekan = diputar sekali ke sesi yang sedang dibuka.`);
  };

  const play = async (m: Macro) => {
    if (playing) {
      playRef.current?.abort();
      return;
    }
    const rfb = getRfb();
    if (!rfb) return;
    const ctrl = new AbortController();
    playRef.current = ctrl;
    setPlaying(m.id);
    onStatus(`Memutar “${m.label}” di ${sessionLabel}…`);
    const done = await playMacro(rfbSink(rfb), m, ctrl.signal);
    playRef.current = null;
    setPlaying(null);
    onStatus(done ? `“${m.label}” selesai diputar di ${sessionLabel}.` : `“${m.label}” dihentikan.`);
  };

  return (
    <>
      {list.map((m) => (
        <button
          key={m.id}
          type="button"
          className={`hotkey hotkey-macro${playing === m.id ? ' hotkey-playing' : ''}`}
          disabled={(disabled || !!recording || !!draft || (!!playing && playing !== m.id)) && !editing}
          aria-label={editing ? `Remove ${m.label}` : playing === m.id ? `Stop ${m.label}` : `Putar ${m.label}`}
          title={editing ? `Remove ${m.label}` : `Putar sekali: ${macroSummary(m)}`}
          onClick={() => (editing ? update(list.filter((x) => x.id !== m.id)) : void play(m))}
        >
          <span>{playing === m.id ? '■ Stop' : `▶ ${m.label}`}</span>
          <small>{editing ? '✕ remove' : macroSummary(m)}</small>
        </button>
      ))}
      {draft ? (
        <form
          className="macro-name"
          onSubmit={(e) => {
            e.preventDefault();
            keep();
          }}
        >
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={16} placeholder={`Macro ${list.length + 1}`} aria-label="Nama macro" autoFocus />
          <button type="submit" className="btn btn-small btn-primary">
            Simpan
          </button>
          <button
            type="button"
            className="btn btn-small"
            onClick={() => {
              setDraft(null);
              onStatus('Rekaman dibuang.');
            }}
          >
            Buang
          </button>
        </form>
      ) : recording ? (
        <button type="button" className="hotkey hotkey-recording" onClick={stopRecording} aria-label="Selesai merekam">
          <span>■ Selesai</span>
          <small>
            {recording.count} event · {recording.secs} s
          </small>
        </button>
      ) : (
        !editing && (
          <button
            type="button"
            className="hotkey hotkey-record"
            disabled={disabled || !!playing || list.length >= MAX_MACROS}
            title={list.length >= MAX_MACROS ? `Maksimal ${MAX_MACROS} macro` : 'Rekam gerakan mouse dan tombol ke sesi ini'}
            onClick={startRecording}
          >
            <span>● Rekam</span>
            <small>macro</small>
          </button>
        )
      )}
    </>
  );
}
