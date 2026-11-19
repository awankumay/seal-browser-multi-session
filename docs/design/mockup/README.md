# Frontend redesign mockup (2026-11-19)

Source of the design canvas "Seal MSB Redesign":
https://claude.ai/artifact/MseZCqzhncEzZaZztHoC9Y (private to the owner until shared).

The `.dc.html` files are Design Component artboards. They need the canvas runtime
(`support.js`), so open them on the canvas above; they do not render on their own.
All numbers, session labels and messages in the artboards are sample data.

## Artboards

| File | Screen | Interactive |
|---|---|---|
| `Main.dc.html` | Sessions dashboard, desktop | yes |
| `Dashboard-Mobile.dc.html` | Sessions dashboard, phone | no |
| `Create-Sheet.dc.html` | "Sesi baru" sheet with ID validation | yes |
| `States.dc.html` | Empty, loading, error, confirm, viewer disconnected, toasts | no |
| `Session.dc.html` | Session detail: Ringkasan / Log / Pengaturan / Diagnostik | yes |
| `Viewer.dc.html` | Desktop viewer with collapsible "Sesi lain" rail | yes |
| `Viewer-Mobile.dc.html` | Game mode on phone, US QWERTY on-screen keyboard | yes |
| `System.dc.html` | System: Status / Browser / Konfigurasi | yes |
| `Login.dc.html` | Login with rate-limit error | no |

## Direction

- Ops console, dial ENERGY 1 / RHYTHM 2 / MOTION 1, shadcn/ui component patterns.
- Graphite ground with amber as the only accent (kept from `frontend/src/styles.css`);
  dark because the main surface is live game video. Green/amber/red only for status.
- IBM Plex Sans + Mono: tabular figures and distinct glyphs for session IDs and ports.
- Identity motif: amber-outlined session ID square, reused in tiles, viewer tabs, rail, tables.
- All UI copy in Bahasa Indonesia; technical terms (Playwright, VNC, WebGL) stay as is.

## Changes against the current UI

| Current | Mockup |
|---|---|
| Mixed English/Indonesian labels | Indonesian throughout |
| "New session" form at the bottom of the dashboard | "Sesi baru" button opens a Sheet |
| Six preview controls in the toolbar | Grid/Fokus, Kualitas, one "Pratinjau" menu |
| Bulk action bar always visible | Shown only when sessions are selected |
| Session detail as one ~20-row list | Grouped cards and tabs |
| Nav: Dashboard / System / Settings | Nav: Sesi / Sistem; settings is a Sistem tab |
| Raw `RUNNING` enum badges | Dot + Indonesian label ("Berjalan", "Crash") |
| Unicode glyph icons (⏸ ⛶ ⌨ ✥ ⋯) | Inline SVG with `aria-label` on icon-only buttons |
| No loading skeleton | Tile-sized skeleton |

## Implementation status

- Implemented in the React dashboard (Tailwind v4 + shadcn/ui-style components in
  `frontend/src/components/ui/`, written by hand on `radix-ui` because the shadcn
  registry is not reachable from the build containers). Tokens live in `frontend/src/index.css`.
- The backend CSP (`style-src 'self'`) forbids injected `<style>` tags, so Radix's
  `react-remove-scroll-bar` is replaced by a small shim (`frontend/src/lib/remove-scroll-bar.ts`)
  through a Vite alias, and toasts are hand-rolled instead of sonner.
- Viewer and game-mode CSS stays as plain CSS in `frontend/src/viewer.css` (`--x-` variables).
- `KEYS` in `frontend/src/hotkeys.ts` now has Semicolon, Quote, BracketLeft, BracketRight,
  Backslash, Equal and Backquote, and the on-screen keyboard is US QWERTY.
- Still open: `frontend/public/favicon.svg` is blue; the mockup uses an amber version. Owner to decide.
