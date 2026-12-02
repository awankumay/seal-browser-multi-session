import { useId, type ReactNode } from 'react';
import { ChartLineIcon, HandIcon, ImageIcon, Maximize2Icon, PanelRightIcon, RotateCwIcon, ScalingIcon, ZapIcon } from 'lucide-react';
import type { PanMode } from '../multiTouch';
import { Switch } from '@/components/ui/switch';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';

export type Quality = 'high' | 'medium' | 'low';
type Toggle = { on: boolean; toggle: () => void };

export interface ViewerSettingsProps {
  scale: boolean;
  onScale: (fit: boolean) => void;
  quality: Quality;
  onQuality: (q: Quality) => void;
  stats: Toggle;
  /** Tombol pintas & macro strip. */
  pins?: Toggle;
  /** Desktop: the "Sesi lain" side panel. */
  rail?: Toggle;
  /** Phones in game mode: landscape without the phone's auto-rotate. */
  landscape?: Toggle;
  /** Browser full screen, offered while it is off. */
  fullscreen?: () => void;
  /** Phones in game mode with Sentuh langsung: what a two-finger drag sends. */
  pan?: { mode: PanMode; onMode: (m: PanMode) => void };
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className="flex flex-col">
      <div className="mb-0.5 mt-2 font-mono text-[11px] uppercase tracking-[0.07em] text-muted-foreground/80">{title}</div>
      {children}
    </div>
  );
}

function Row({ icon, label, hint, children, htmlFor }: { icon: ReactNode; label: string; hint?: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="flex min-h-11 items-center gap-3 text-sm [&>svg]:size-[18px] [&>svg]:shrink-0 [&>svg]:text-muted-foreground">
      {icon}
      <label htmlFor={htmlFor} className="min-w-0 flex-1 cursor-pointer">
        {label}
        {hint && <small className="block text-xs leading-snug text-muted-foreground">{hint}</small>}
      </label>
      {children}
    </div>
  );
}

function SwitchRow({ icon, label, hint, value }: { icon: ReactNode; label: string; hint?: string; value: Toggle }) {
  const id = useId();
  return (
    <Row icon={icon} label={label} hint={hint} htmlFor={id}>
      <Switch id={id} checked={value.on} onCheckedChange={value.toggle} />
    </Row>
  );
}

const PANS: [PanMode, string][] = [
  ['right', 'Klik kanan'],
  ['middle', 'Klik tengah'],
  ['arrows', 'Panah ← →'],
];

const QUALITIES: [Quality, string][] = [
  ['high', 'Tinggi'],
  ['medium', 'Sedang'],
  ['low', 'Hemat'],
];

/**
 * The viewer's less-used settings in one list: the "Tampilan" sheet / popover
 * and the game-mode menu show the same rows.
 */
export function ViewerSettings({ scale, onScale, quality, onQuality, stats, pins, rail, landscape, fullscreen, pan }: ViewerSettingsProps) {
  return (
    <div className="flex flex-col" data-testid="viewer-settings">
      <Group title="Layar">
        <Row icon={<ScalingIcon />} label="Skala">
          <ToggleGroup type="single" value={scale ? 'fit' : 'one'} onValueChange={(v) => v && onScale(v === 'fit')} aria-label="Skala layar">
            <ToggleGroupItem value="fit">Pas layar</ToggleGroupItem>
            <ToggleGroupItem value="one">1:1</ToggleGroupItem>
          </ToggleGroup>
        </Row>
        {landscape && <SwitchRow icon={<RotateCwIcon />} label="Landscape" hint="Tanpa auto-rotate HP" value={landscape} />}
        {fullscreen && (
          <Row icon={<Maximize2Icon />} label="Layar penuh">
            <button type="button" className="h-8 cursor-pointer rounded-md border bg-card px-3 text-[13px] hover:bg-muted pointer-coarse:h-10" onClick={fullscreen}>
              Nyalakan
            </button>
          </Row>
        )}
      </Group>
      {pan && (
        <Group title="Sentuh">
          <Row icon={<HandIcon />} label="Geser 2 jari" hint="Cubit = zoom. 2 jari atas/bawah = scroll (tas, menu). 2 jari kanan/kiri, atau tahan 2 jari sebentar lalu geser ke mana saja = geser peta, dikirim sebagai:">
            <span />
          </Row>
          <ToggleGroup type="single" value={pan.mode} onValueChange={(v) => v && pan.onMode(v as PanMode)} aria-label="Geser 2 jari" className="grid w-full grid-cols-3">
            {PANS.map(([m, label]) => (
              <ToggleGroupItem key={m} value={m}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Group>
      )}
      <Group title="Stream">
        <Row icon={<ImageIcon />} label="Kualitas gambar" hint="Hemat = lebih lancar di koneksi lambat">
          <span />
        </Row>
        <ToggleGroup type="single" value={quality} onValueChange={(v) => v && onQuality(v as Quality)} aria-label="Kualitas gambar stream" className="grid w-full grid-cols-3">
          {QUALITIES.map(([q, label]) => (
            <ToggleGroupItem key={q} value={q}>
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <SwitchRow icon={<ChartLineIcon />} label="Statistik stream" hint="FPS, ping, bandwidth, CPU server" value={stats} />
      </Group>
      {(pins || rail) && (
        <Group title="Panel">
          {pins && <SwitchRow icon={<ZapIcon />} label="Tombol pintas & macro" hint="Tombol berlabel seperti Ctrl+V, F5, dan macro" value={pins} />}
          {rail && <SwitchRow icon={<PanelRightIcon />} label="Sesi lain di samping" value={rail} />}
        </Group>
      )}
    </div>
  );
}
