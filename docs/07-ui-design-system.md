# NEXUS — Phase 7: UI & Design System

> Document 07 of the design series. Consistent with `BRIEF.md`, ADR-000..ADR-019, and the
> product vision (doc 01). Aesthetic north: Linear × Arc × Raycast × Bloomberg Terminal —
> dark-first, dense but calm, keyboard-first, premium. Everything here runs locally
> (ADR-015): self-hosted fonts, owned shadcn components, no CDN assets, no external
> requests of any kind from the UI layer.

## Table of contents

1. [Design philosophy](#1-design-philosophy)
2. [Design tokens](#2-design-tokens)
3. [The app shell](#3-the-app-shell)
4. [Component inventory](#4-component-inventory)
5. [Screen-by-screen specs](#5-screen-by-screen-specs)
6. [Interaction principles](#6-interaction-principles)
7. [Accessibility](#7-accessibility)
8. [Perceived performance](#8-perceived-performance)
9. [Open questions](#9-open-questions)

---

## 1. Design philosophy

Five rules that resolve every visual argument, in order:

1. **Terminal calm.** Bloomberg density without Bloomberg chaos: one accent hue, two data
   hue families per view maximum, whitespace measured in 4px increments, and motion only
   where state actually changed. Density is achieved with typography and spacing, never
   with visual noise.
2. **Glass is for the transient.** Glassmorphism appears *only* on surfaces that float
   over content and will leave (command palette, dock, peeks, dialogs, capture bar).
   Static panels are opaque. This keeps blur cheap, contrast controllable, and the effect
   special instead of soupy.
3. **Scores are citizens, not decoration.** Importance/priority/risk render through exactly
   one component family (ScoreRing/ScoreBadge) with one color system, everywhere. A score
   always shows its number, its trend, and a one-keystroke path to its provenance
   (ADR-016, principle 2 of doc 01).
4. **The keyboard is the primary pointer.** Every interactive element is reachable by
   keyboard; the palette is the front door; single-key chords operate list surfaces. Mouse
   support is complete but never required.
5. **Honest states are designed states.** Offline, over-budget, cold-start, and
   floor-only-score states get first-class visual treatments (status chips, dashed
   confidence rings) — never error dialogs (ADR-009, ADR-019).

---

## 2. Design tokens

Tokens live in `packages/ui/src/theme.css` as a Tailwind v4 `@theme` block. Dark is the
default (`:root`); light is an override on `:root[data-theme="light"]`. All colors are
OKLCH — perceptually uniform lightness is what makes the score ramps and the elevation
ladder work.

### 2.1 Dark palette — background elevations, glass, borders, text

```css
@theme {
  /* Background elevation ladder (0 = app canvas … 3 = overlays) */
  --color-bg-0: oklch(0.135 0.012 270);   /* app canvas  ≈ #0d0e13 */
  --color-bg-1: oklch(0.165 0.013 270);   /* panels, sidebar        */
  --color-bg-2: oklch(0.195 0.014 270);   /* cards, tiles, rows     */
  --color-bg-3: oklch(0.225 0.015 270);   /* popovers, menus        */
  --color-bg-hover: oklch(0.24 0.016 270);
  --color-bg-active: oklch(0.27 0.018 270);

  /* Glass recipe components (transient surfaces only — see §2.6) */
  --glass-tint: oklch(0.195 0.014 270 / 0.72);
  --glass-tint-heavy: oklch(0.165 0.013 270 / 0.85);
  --blur-glass-sm: 10px;    /* tooltips-scale peeks        */
  --blur-glass-md: 18px;    /* dock, capture bar, dialogs  */
  --blur-glass-lg: 28px;    /* command palette             */

  /* Borders */
  --color-border-subtle: oklch(1 0 0 / 0.06);
  --color-border:        oklch(1 0 0 / 0.10);
  --color-border-strong: oklch(1 0 0 / 0.16);
  --color-border-focus:  var(--color-accent);

  /* Text hierarchy (contrast vs bg-0: 14.9:1 / 7.6:1 / 4.7:1) */
  --color-text-primary:   oklch(0.94 0.005 270);
  --color-text-secondary: oklch(0.74 0.008 270);
  --color-text-tertiary:  oklch(0.58 0.010 270);
  --color-text-disabled:  oklch(0.42 0.010 270);
```

### 2.2 Accent and semantic colors (tuned for dark)

```css
  /* Accent: electric indigo. One accent. Everything AI-active glows this hue. */
  --color-accent:        oklch(0.70 0.155 278);
  --color-accent-hover:  oklch(0.75 0.165 278);
  --color-accent-press:  oklch(0.64 0.150 278);
  --color-accent-subtle: oklch(0.70 0.155 278 / 0.14);  /* fills, selected rows */
  --color-accent-text:   oklch(0.80 0.130 278);          /* accent-on-dark text  */

  /* Semantic — chroma pulled down vs light-theme norms so they sit on dark
     without vibrating; each has a -subtle wash for badges/rows. */
  --color-success: oklch(0.74 0.145 160);  --color-success-subtle: oklch(0.74 0.145 160 / 0.13);
  --color-warn:    oklch(0.80 0.140  85);  --color-warn-subtle:    oklch(0.80 0.140  85 / 0.13);
  --color-danger:  oklch(0.68 0.185  25);  --color-danger-subtle:  oklch(0.68 0.185  25 / 0.13);
  --color-info:    oklch(0.74 0.120 230);  --color-info-subtle:    oklch(0.74 0.120 230 / 0.13);
```

### 2.3 Score-visualization ramps (colorblind-safe)

Design rule: **magnitude encodes as lightness, dimension encodes as hue family, and the
number is always printed.** Every ramp is monotonic in OKLCH lightness (0.42 → 0.84), so
the ramps survive grayscale, protanopia, and deuteranopia — brightness alone tells you
"how much." The three hue families (violet / cyan / amber-orange) remain mutually
distinguishable under both common dichromacies (violet-vs-cyan-vs-orange never collapses
the way red-vs-green does). Color is never the sole channel: ScoreRing/ScoreBadge always
render the numeral.

```css
  /* Importance — violet family */
  --color-imp-1: oklch(0.42 0.020 295); /* 0–19  */
  --color-imp-2: oklch(0.52 0.060 295); /* 20–39 */
  --color-imp-3: oklch(0.62 0.100 296); /* 40–59 */
  --color-imp-4: oklch(0.72 0.140 298); /* 60–79 */
  --color-imp-5: oklch(0.83 0.170 300); /* 80–100 */

  /* Priority — cyan family */
  --color-pri-1: oklch(0.42 0.020 230);
  --color-pri-2: oklch(0.53 0.070 225);
  --color-pri-3: oklch(0.63 0.100 220);
  --color-pri-4: oklch(0.73 0.120 215);
  --color-pri-5: oklch(0.84 0.130 210);

  /* Risk — amber→orange family (calm when low, hot when high) */
  --color-risk-1: oklch(0.42 0.020 70);
  --color-risk-2: oklch(0.52 0.060 65);
  --color-risk-3: oklch(0.63 0.100 58);
  --color-risk-4: oklch(0.74 0.140 50);
  --color-risk-5: oklch(0.84 0.170 45);
```

In the light theme the ramps invert lightness (0.75 → 0.35, same hues/chroma) so "more"
stays "more saturated-and-darker" against a white canvas. Confidence is *not* a ramp: it
renders as ring completeness/dash pattern (§4), because confidence qualifies a score
rather than being one.

### 2.4 Typography

Self-hosted via `next/font/local` (ADR-015 — no runtime font fetches):

- **UI face: Inter Variable** (`InterVariable.woff2`, single file, wght 100–900 + opsz).
  Chosen over Geist for its optical-size axis (crisper at 11–13px data sizes) and larger
  glyph set. `font-feature-settings: "tnum", "cv10"` on all numeric/data surfaces —
  tabular numerals are non-negotiable for a terminal aesthetic.
- **Data face: JetBrains Mono Variable** (`JetBrainsMono[wght].woff2`) for metrics, IDs,
  timestamps, money, code, and the Inspector. Mono is the "this is machine truth" signal.

```css
  --font-sans: "Inter Variable", ui-sans-serif, system-ui, sans-serif;
  --font-mono: "JetBrains Mono Variable", ui-monospace, monospace;

  /* Type scale — dense UI base is 13px, not 16px */
  --text-2xs: 0.6875rem; --text-2xs--line-height: 0.875rem; /* 11/14 micro labels   */
  --text-xs:  0.75rem;   --text-xs--line-height:  1rem;     /* 12/16 meta, badges   */
  --text-sm:  0.8125rem; --text-sm--line-height:  1.25rem;  /* 13/20 default UI     */
  --text-base:0.875rem;  --text-base--line-height:1.375rem; /* 14/22 reading rows   */
  --text-md:  1rem;      --text-md--line-height:  1.5rem;   /* 16/24 briefing body  */
  --text-lg:  1.125rem;  --text-lg--line-height:  1.625rem; /* 18/26 section heads  */
  --text-xl:  1.375rem;  --text-xl--line-height:  1.875rem; /* 22/30 page titles    */
  --text-2xl: 1.75rem;   --text-2xl--line-height: 2.125rem; /* 28/34 hero numbers   */
  --text-3xl: 2.125rem;  --text-3xl--line-height: 2.5rem;   /* 34/40 briefing title */
```

Weights (variable axis): 400 body · 450 UI default · 500 emphasized rows · 560 headings ·
650 hero numerals. Long-form (BriefingReader) uses `--text-md` at 400 with 68ch measure;
everything else defaults to `--text-sm` at 450.

### 2.5 Spacing & radius

```css
  --spacing: 0.25rem;  /* 4px base grid; Tailwind v4 derives the scale */
  /* Canonical steps used in specs: 2,4,6,8,12,16,20,24,32,40,48,64 px */

  --radius-xs: 4px;   /* badges, keycaps          */
  --radius-sm: 6px;   /* buttons, inputs, chips   */
  --radius-md: 8px;   /* cards, tiles, rows       */
  --radius-lg: 12px;  /* dialogs, panels, dock    */
  --radius-xl: 16px;  /* command palette, peeks   */
  --radius-full: 9999px;
```

### 2.6 Elevation: shadow vs glow strategy

Dark UIs can't rely on shadow alone — shadows on near-black read as nothing. NEXUS uses a
three-tool ladder, applied in this order:

1. **Background step** (primary): elevation = `bg-N` ladder. A card is above a panel
   because it is one step lighter, period.
2. **Edge light** (secondary): raised surfaces get `border: 1px solid var(--color-border)`
   plus an inset top highlight `box-shadow: inset 0 1px 0 oklch(1 0 0 / 0.05)` —
   simulated overhead light, the Linear trick.
3. **Ambient shadow** (overlays only): `--shadow-overlay: 0 16px 48px oklch(0 0 0 / 0.5),
   0 2px 8px oklch(0 0 0 / 0.35)` for palette/dialogs/peeks, so glass visibly floats.

**Glow is reserved for liveness, never elevation:** the only glows in the product are the
accent focus ring, the pulsing 1px accent ring on a running AgentRunViewer/dock chip, and
the capture-confirm flash. Rule: if it glows, the machine is doing something *right now*.

Glass recipe (transient surfaces only): `background: var(--glass-tint);
backdrop-filter: blur(var(--blur-glass-md)) saturate(140%);` + edge light + ambient
shadow. Text-bearing regions inside glass sit on an additional `--glass-tint-heavy` wash
to hold the contrast floor (§7). `@supports not (backdrop-filter)` falls back to opaque
`bg-3` — the layout never depends on blur existing.

### 2.7 Light theme

Same token names, remapped under `:root[data-theme="light"]` — components never know
which theme they're in. Philosophy: light NEXUS is "paper terminal," not inverted dark —
canvas is warm paper-white, elevation goes *down* in lightness (cards slightly darker
than canvas won't work — cards stay white, canvas is tinted), borders carry more load
because edge-light tricks don't exist in light mode.

```css
:root[data-theme="light"] {
  --color-bg-0: oklch(0.975 0.004 270); --color-bg-1: oklch(1 0 0);
  --color-bg-2: oklch(1 0 0);           --color-bg-3: oklch(1 0 0);
  --color-border-subtle: oklch(0 0 0 / 0.06); --color-border: oklch(0 0 0 / 0.10);
  --color-border-strong: oklch(0 0 0 / 0.18);
  --color-text-primary: oklch(0.22 0.01 270); --color-text-secondary: oklch(0.45 0.01 270);
  --color-text-tertiary: oklch(0.58 0.01 270);
  --color-accent: oklch(0.56 0.19 278);  /* darker for 4.5:1 on white */
  /* semantic + ramps: lightness-inverted variants, same hues (§2.3) */
  --shadow-overlay: 0 16px 48px oklch(0 0 0 / 0.14), 0 2px 8px oklch(0 0 0 / 0.08);
}
```

### 2.8 Motion tokens

```css
  --duration-instant: 80ms;   /* hover states, key highlights      */
  --duration-fast: 120ms;     /* fades, palette open, row selects  */
  --duration-base: 180ms;     /* dialogs, peeks, dock expand       */
  --duration-slow: 240ms;     /* panel slides, layout shifts       */
  --duration-deliberate: 320ms; /* celebration, review-card flips  */

  --ease-out: cubic-bezier(0.25, 1, 0.5, 1);       /* default: fast start, soft land */
  --ease-in-out: cubic-bezier(0.65, 0, 0.35, 1);   /* moving between positions      */
  --ease-exit: cubic-bezier(0.4, 0, 1, 1);         /* leaving surfaces — get out fast */
```

Motion (the library) spring configs, exported from `packages/ui/src/motion.ts`:

```ts
export const springs = {
  snappy:  { type: "spring", stiffness: 550, damping: 42, mass: 0.9 }, // palette, peeks
  gentle:  { type: "spring", stiffness: 260, damping: 32, mass: 1 },   // dock, panels
  settle:  { type: "spring", stiffness: 170, damping: 26, mass: 1 },   // graph layout
} as const;
```

Rules: nothing bounces (overshoot ≤ 1%); transforms and opacity only (no layout-property
animation); every animation has a reduced-motion variant (§7); list reordering uses FLIP
via Motion `layout` with `settle`, capped at 12 animated rows — beyond that, cut.

---

## 3. The app shell

```
┌────┬──────────────────────────────────────────────────────────────┐
│    │  ⌘K Command palette (overlay, glass-lg)                      │
│ S  │ ┌──────────────────────────────────────────────────────────┐ │
│ i  │ │                                                          │ │
│ d  │ │                    Active surface                        │ │
│ e  │ │              (Today, Knowledge, Execution…)              │ │
│ b  │ │                                                          │ │
│ a  │ └──────────────────────────────────────────────────────────┘ │
│ r  │      ┌────────────────────────────────────────────┐          │
│    │      │  Dock (glass-md, floating, bottom-center)  │          │
└────┴──────┴────────────────────────────────────────────┴──────────┘
```

### 3.1 Sidebar

Left rail, `bg-1`, opaque (rule §1.2). Two widths: expanded 248px, collapsed 60px icon
rail (`Cmd+B` or `[` toggles; preference persisted). Sections top-to-bottom:

1. **Workspace switcher** (Personal / Business — ADR-008), compact popover.
2. **Now group:** Today, Inbox (unread-capture badge count), Briefings.
3. **Modules group:** Knowledge, Execution, Learning, Health, Business, Decisions —
   each with an optional right-aligned status glyph (due count, risk flag dot) that is a
   *count*, never an animation.
4. **Pinned:** user-pinned entities (a client, a goal, a deck) — drag or `>pin` to add.
5. **Foot:** Memory & Inspector, Settings, and the **SystemChip** — the honest-state
   indicator: `● local · model ok`, `◐ offline — floor mode`, `◍ budget cap reached`.
   Clicking it opens the Inspector's gateway panel (doc 01 principle 9).

Sidebar rows: 32px height, `--text-sm`/450, icon 16px, selected row gets
`accent-subtle` fill + 2px accent left bar. Keyboard: sidebar is skippable — navigation
happens via `G` chords and the palette; the rail is a map, not a route.

### 3.2 The Dock

Bottom-center floating strip, glass-md, `radius-lg`, max 5 chips, 44px tall. The Dock is
**pinned live surfaces** — things that are *running or due now*, each a chip with live
state, each expandable to a popover without leaving the current surface:

- **Today chip** — next planned block + focus recommendation title. Click/`Enter`: peek
  of today's plan; `F` starts the block's focus session.
- **Agent chip(s)** — one per active Cortex run: agent name + current step ("Strategy ·
  step 3/7"), 1px pulsing accent ring (the only ambient animation in the product).
  Expands to a mini AgentRunViewer; `Esc` collapses.
- **Capture chip** — permanent; shows capture streak dot. Click = QuickCapture (same as
  `Cmd+Shift+C`).
- **Review chip** — appears only when reviews are due ("9 due · ~6 min"). Digest-first
  philosophy: this badge *is* the notification (§6.4).
- **Focus chip** — appears during a focus session: elapsed time, task name; replaces the
  Today chip while active.

Dock hides during ReviewSession and BriefingReader full-focus modes; `Cmd+J` toggles it
manually. Nothing in the Dock ever modals, sounds, or moves on its own beyond the agent
pulse.

### 3.3 Command palette (cmdk)

The primary interface. Centered overlay, glass-lg, `radius-xl`, 640px wide, opens with
`Cmd+K` in under 50ms (§8). Five modes, switched by prefix (typed or via mode pills):

| Mode | Prefix | Behavior |
|---|---|---|
| **Navigate** | *(none)* | Fuzzy match over surfaces, entities, pinned items, recents. Top section "Best match" ranked by frecency × importance score. |
| **Search everything** | `/` | Full ADR-011 pipeline: FTS5 + semantic + graph expansion, grouped by entity type, with match-context snippets. Enter opens; `Cmd+Enter` opens EntityPeek instead. |
| **Command** | `>` | Every registered command (below). Shows keybinding hints right-aligned in keycap style. |
| **Create** | `+` | `+task Fix pricing page` parses inline (type, title, `#project`, `!priority`, `@date`); preview row shows the parse before commit. |
| **Ask AI** | `?` | Free-text question routed to chat with graph context; answer streams *inside the palette* (max 8 lines, "Continue in chat →"). Degrades offline to a search-everything result set with a floor-mode notice. |

Palette internals: `↑↓` navigate, `Enter` run, `Cmd+Enter` secondary action (peek/open
in split), `Tab` cycles mode pills, `Backspace` on empty input exits mode, `Esc` closes.
Every list row shows: icon, title, right meta (type, score badge, or keybinding).

**Command registry — v1 set (28 commands).** IDs are stable (`palette.command.*` events
feed self-telemetry). Chords: `G` then key = navigate; single letters act only when no
input is focused.

| # | Command | Default binding | Notes |
|---|---|---|---|
| 1 | Go to Today | `G T` | |
| 2 | Go to Inbox | `G I` | |
| 3 | Go to Knowledge | `G K` | |
| 4 | Go to Execution | `G E` | |
| 5 | Go to Learning | `G L` | |
| 6 | Go to Health | `G H` | |
| 7 | Go to Business | `G B` | |
| 8 | Go to Decisions | `G D` | |
| 9 | Go to Memory | `G M` | |
| 10 | Open Inspector | `G X` | Provenance home (ADR-016) |
| 11 | Open Settings | `G S` | |
| 12 | Quick capture | `C` / `Cmd+Shift+C` | Global, works over any surface |
| 13 | Create task | `+` then `t` | Palette create-mode shortcut |
| 14 | Create note | `+` then `n` | |
| 15 | Create goal | `+` then `g` | Offers Planner decomposition after save |
| 16 | Log decision | `+` then `d` | Opens Decision form |
| 17 | Log health entry | `+` then `h` | 30-second keyboard form |
| 18 | Start focus session | `F` | On current/selected task |
| 19 | End focus session | `Shift+F` | Prompts outcome confirm |
| 20 | Start review session | `R` | Opens SRS flow if cards due |
| 21 | Open Morning Briefing | `G Y` | Y = "your day" |
| 22 | Start Evening Review | `Shift+R` | |
| 23 | Run agent… | `>agent` | Submenu: Planner, Curator, Writer, Strategist |
| 24 | Ask NEXUS | `?` in palette | |
| 25 | Search everything | `/` in palette | |
| 26 | Toggle sidebar | `Cmd+B` / `[` | |
| 27 | Toggle Dock | `Cmd+J` | |
| 28 | Toggle theme | `>theme` | Dark / light / system |
| 29 | Import file… | `>import` | Opens import wizard (CSV/MD/TXT) |
| 30 | Undo last AI action | `Cmd+Alt+Z` | Global AI-undo stack (§6.5) |

### 3.4 The full keyboard map

| Scope | Key | Action |
|---|---|---|
| Global | `Cmd+K` | Command palette |
| Global | `Cmd+Shift+C` | QuickCapture (even mid-dialog) |
| Global | `Cmd+B` `[` | Sidebar toggle |
| Global | `Cmd+J` | Dock toggle |
| Global | `Cmd+/` | Keyboard-map overlay (searchable) |
| Global | `Cmd+Alt+Z` | Undo last AI action |
| Global | `Esc` | Close topmost layer (peek → dialog → palette) |
| No-input focus | `G` + letter | Navigate chords (table above) |
| No-input focus | `C` `F` `R` | Capture / Focus / Review |
| Lists & boards | `↑↓` or `J K` | Move selection (roving tabindex) |
| Lists & boards | `Enter` | Open selected |
| Lists & boards | `Space` | EntityPeek on selected |
| Lists & boards | `E` | Edit inline |
| Lists & boards | `X` | Multi-select toggle |
| Kanban | `H L` or `←→` | Move selection across columns |
| Kanban | `Shift+←→` | Move *card* across columns (FSM transition) |
| Recommendation rows | `A` / `S` / `D` | Accept / Snooze / Dismiss-with-reason |
| Score elements | `W` | "Why?" — open provenance in Inspector |
| Graph canvas | `←↑↓→` | Move node selection along edges |
| Graph canvas | `Enter` / `Space` | Focus node / peek node |
| Graph canvas | `+ -` `0` | Zoom in/out / fit |
| Review session | `Space` | Reveal answer |
| Review session | `1 2 3 4` | Grade: again / hard / good / easy |
| Dialogs | `Cmd+Enter` | Primary action |
| Chat/streams | `Cmd+.` | Stop generation |

Because NEXUS runs in a browser (doc 01 §8), reserved browser keys (`Cmd+T`, `Cmd+W`,
`Cmd+N`, `Cmd+L`) are never bound. All bindings are remappable in Settings → Keyboard;
the map overlay reflects user overrides.

### 3.5 Omnipresent QuickCapture

`Cmd+Shift+C` anywhere — including over dialogs and mid-review — raises the CaptureBar
(§4): a single glass-md input, bottom-third of the screen, above everything
(z-index above dialogs; capture must never be blocked — doc 01 principle 5). Type,
`Enter`, gone: target < 5s impulse-to-persisted (Capture Latency metric). `Tab` cycles
type hint (auto / note / idea / task); `#` links a project; plain-English dates parse
locally (chrono-node — a local npm dependency, not a service). On commit: 120ms accent
flash on the Dock capture chip, row lands in Inbox, enrichment jobs fire (ADR-006) —
the UI never waits for them.

---

## 4. Component inventory

### 4.1 Base layer — owned shadcn components we keep

Copied into `packages/ui` (ADR-015), restyled to tokens, kept API-compatible upstream
where possible: `Button, IconButton, Input, Textarea, Select, Combobox, Checkbox,
Switch, RadioGroup, Slider, Dialog, Sheet, Popover, Tooltip, DropdownMenu, ContextMenu,
Tabs, Badge, Card, Separator, ScrollArea, Skeleton, Progress, Toast (sonner), Command
(cmdk), Table, Calendar, Avatar, Kbd`. Dropped: Accordion (peeks replace it), Carousel,
NavigationMenu (palette + sidebar replace it).

### 4.2 NEXUS component layer

All in `packages/ui/src/nexus/`. Props sketches are the real contracts (Zod-mirrored
where they cross the wire).

**ScoreRing** — the canonical score display.
```ts
type ScoreRingProps = {
  value: number;                      // 0–100
  kind: "importance" | "priority" | "risk";
  size?: "sm" | "md" | "lg";          // 16 / 24 / 40 px
  confidence?: number;                // 0–1 → ring becomes dashed below 0.5,
                                      //   dash density ∝ (1 - confidence)
  trend?: "up" | "down" | "flat";     // micro-arrow beside numeral
  floorOnly?: boolean;                // true = thin outline style: "algorithmic
                                      //   floor, LLM refinement pending" (ADR-019)
  onWhy?: () => void;                 // W key / click → Inspector provenance
};
```
Behavior: arc fill = value, color = ramp stop (§2.3), numeral always rendered in mono.
Animates only on value *change* (arc sweep, 240ms, `--ease-out`); never on mount.

**ScoreBadge** — inline text-context variant: `{ value, kind, confidence?, compact? }`.
Renders `▮ 94` pill with ramp background at `-subtle` alpha; used in table rows and
briefing prose.

**InsightCard** — renders any entity's Insight contract (ADR-019): summary, three
ScoreBadges, suggested actions, relationship chips. `{ entityRef: {type, id}, dense?,
sections?: ("summary"|"scores"|"actions"|"relations")[] }`. Actions inside route through
RecommendationCard semantics.

**RecommendationCard** — the accept/snooze/dismiss atom of the whole product.
```ts
type RecommendationCardProps = {
  rec: { id: string; title: string; body?: string; evidenceIds: string[];
         source: "briefing" | "risk-flag" | "agent" | "review-queue";
         expectedValue?: string };
  onAccept: () => void;                       // A — optimistic, undoable
  onSnooze: (until: "tonight"|"tomorrow"|"next-week"|Date) => void;  // S
  onDismiss: (reason: "not-relevant"|"wrong"|"already-done"|"other",
              note?: string) => void;         // D — reason is REQUIRED; it is
};                                            //   AGR training signal (doc 01 §7)
```
Dismiss opens an inline 4-option reason row (keyboard 1–4), not a dialog. Every action
emits `recommendation.responded` — the flywheel's labeled data.

**EntityPeek** — hover/`Space` preview of any node. `{ entityRef, anchor, pin? }`.
Glass-sm popover: title, type, InsightCard-dense, last-3 timeline events, "open ↵ ·
graph G · why W" footer. Opens after 350ms hover intent or instantly on `Space`; content
is pre-fetched on focus (§8). Pinnable into a floating mini-panel.

**GraphCanvas** — the knowledge-graph view. Canvas 2D renderer (not SVG — SVG DOM dies
past ~1k nodes; not WebGL in v1 — see §9).
```ts
type GraphCanvasProps = {
  focus: EntityRef;  depth?: 1 | 2 | 3;       // neighborhood scope, default 2
  filter?: { nodeTypes?: NodeType[]; edgeTypes?: EdgeType[]; minImportance?: number };
  colorBy?: "type" | "importance" | "risk" | "retention";
  onSelect: (ref: EntityRef) => void;  onFocusChange: (ref: EntityRef) => void;
};
```
Behavior: local force layout (d3-force in a Web Worker; positions cached per focus node
in SQLite so revisits don't re-simulate). **Level-of-detail:** zoom < 0.5 → dots +
cluster hulls only; 0.5–1.2 → dots + labels for importance ≥ 60; > 1.2 → full labels +
edge labels + score dots. Keyboard: arrows walk edges (nearest neighbor in pressed
direction), `Enter` re-focuses, `Space` peeks. Machine-proposed edges render dashed
until confirmed. Full a11y fallback: §7.

**TimelineView** — event-store timeline for an entity or a day. `{ scope: EntityRef |
{day: string}, kinds?: EventKind[], virtualized: true }`. Rows are events with mono
timestamps; clicking an event opens its Inspector trace. Doubles as audit view (ADR-006).

**KanbanBoard** — `{ columns: {state: TaskState; wip?: number}[], items, groupBy?,
onMove(item, toState) }`. Column moves call FSM transitions (ADR-013) — an illegal
transition renders the drop target disabled, teaching the state machine visually.
Virtualized per column; full keyboard (§3.4).

**MetricTile** — Bloomberg atom. `{ label, value, unit?, delta?: {value, direction,
period}, spark?: number[], intent?: "neutral"|"good"|"bad", onDrill? }`. Mono numerals,
`--text-2xl`/650; delta colored by *intent* not sign (revenue down = bad-orange, churn
down = good-green).

**Sparkline** — `{ data: number[], width?, height?, band?: {lo: number[], hi: number[]} }`.
Pure SVG path, no axes, 1.5px stroke, current-value dot; optional uncertainty band at
12% alpha.

**TrendChart** — full chart: `{ series: {id, label, data: {t, v, lo?, hi?}[]}[],
range: "7d"|"28d"|"90d"|"1y", annotations?: {t, label, kind}[] }`. Uncertainty bands
(lo/hi from EWMA variance or forecast intervals) render as filled area at 12% alpha —
honest-numbers principle: forecasts are *never* drawn as confident lines. Crosshair with
mono readout; annotation flags for events ("runway recompute", "review missed").

**BriefingReader** — long-form generated docs. `{ docId, mode: "focus"|"inline" }`.
68ch measure, `--text-md`, generous 1.7 line-height — the one deliberately *un*-dense
surface. Every claim sentence carries an inline **"why?"** affordance (superscript ⌾,
`W` when caret-selected) opening the Inspector provenance chain (events → scores →
model calls). Recommendation blocks embed live RecommendationCards. Renders from
streamed markdown per §6.3.

**AgentRunViewer** — live Cortex run (ADR-010). `{ runId, dense? }`. Vertical step list:
done steps collapse to one line (name, duration, token cost in mono), current step
streams output live under a pulsing accent dot, pending steps are ghosted. Per-step
"inputs/outputs" disclosure reads the SQLite checkpoint. Controls: pause, cancel,
budget meter (spent/cap). Dense mode is the Dock popover.

**ApprovalGateDialog** — the gate every agent side effect passes (ADR-010).
`{ gate: { runId, stepId, proposal: ProposedAction[], rationale: string,
evidenceIds: string[] }, onApprove(ids), onReject(ids, reason?), onEdit(id) }`.
Diff-style rendering: creates in green-subtle, mutations show before→after, per-item
checkboxes — partial approval is first-class. `Cmd+Enter` approves checked; nothing
executes until then. Never auto-focuses the approve button (no reflex-Enter accidents).

**MemoryInspector** — trust surface for ADR-012 memory. `{ layer?: "episodic"|
"semantic"|"procedural", query? }`. Table: memory text, confidence (with decay
sparkline), provenance count, last reinforced. Row actions: correct (opens editor —
writes a supersede record), delete (cascades via provenance), pin (exempt from decay).
Correcting shows the downstream artifacts that will be invalidated — provenance is
bidirectional (doc 01 §5.8).

**CommandPalette** — §3.3; owns mode state, frecency index, and the in-palette AI
stream. **CaptureBar** — §3.5.

**ReviewSession** — SRS flow. `{ queue: CardRef[], sessionBudgetMin?: number }`.
Full-focus surface (Dock hides): one card centered, `Space` reveal, `1–4` grade,
190ms flip (opacity+scale, not 3D). Progress dots on top; end screen shows retention
delta and streak — then *returns the user exactly where they were*.

**FocusTimer** — `{ taskRef, plannedMin?: number }`. Starts/ends `session.*` events
(Cognitive OS telemetry). Renders in the Dock focus chip; elapsed mono counter, subtle
progress arc; end flow confirms outcome ("finished / progressed / interrupted" — one
keystroke) feeding the Evening Review pre-fill.

---

## 5. Screen-by-screen specs

Conventions for every surface: opaque `bg-0` canvas; header row = title (`--text-xl`),
scope filters, and a right-aligned mono "as-of" timestamp (data honesty); all lists
virtualized; all states below are designed, not fallbacks. **Degraded/offline is uniform
across screens:** SystemChip shows `◐ floor mode`, LLM-refined text collapses to
algorithmic values with `floorOnly` ScoreRings, queued-refinement rows show a ghost
"will refine when online" note — no feature disappears (ADR-019).

### 5.1 Today / Home

```
┌ Today · Tue Jul 21 ─────────────────────────── as of 06:31 ─┐
│ ┌─ Morning Briefing (BriefingReader inline) ──────────────┐ │
│ │  Focus: Finish Meridian proposal   [pri 94 ◔] why?      │ │
│ │  Risk: Northgate quiet 12d         [risk 71 ◔] why?     │ │
│ │  … 3 more sections, each with inline why? affordances   │ │
│ └─────────────────────────────────────────────────────────┘ │
│ ┌─ Recommendations ───────────┐ ┌─ Plan ──────────────────┐ │
│ │ RecommendationCard (A/S/D)  │ │ 08:30 ▓ Proposal (deep) │ │
│ │ RecommendationCard          │ │ 11:00 ░ Client check-in │ │
│ │ RecommendationCard          │ │ 16:00 ░ Review · 6 min  │ │
│ └─────────────────────────────┘ └─────────────────────────┘ │
└──────────────────────── Dock ───────────────────────────────┘
```
**Interactions:** briefing first (the product's face); `J/K` moves through
recommendation cards, `A/S/D` responds, `W` explains; plan blocks start focus sessions
with `F`. **Keyboard flow:** land → `J` to first rec → respond → `F` on top plan block:
a full morning triage with six keystrokes. **Empty state (day 1):** the briefing slot
renders a *sample briefing about NEXUS itself* ("This is what your mornings will look
like") plus two live starter cards: "Capture your first thought — press `C`" and "Add
one goal — the Planner will decompose it" (the <10-min wow, doc 01 risk 1). **Loading:**
briefing skeleton (title bar + 4 text rows) only if generation is still running;
recommendations render instantly from the floor selector.

### 5.2 Capture / Inbox triage

Single centered column (640px) of untriaged captures, newest first. Each row: capture
text, auto-classified type chip, machine-proposed links as dashed chips ("→ Q3 Revenue
· proposed"), enrichment status glyph.
**Interactions:** this surface is a keyboard triage machine — `J/K` move; `Enter`
confirm-as-classified; `T/N/I/D` re-type as task/note/idea/decision; `#` edit links;
`Backspace` archive; `X` multi-select then bulk. Confirming a proposed edge is one
keystroke — it feeds Graph Connectivity (doc 01 §7). **Keyboard flow:** clear 10 items
in ~30 seconds. **Empty state:** "Inbox zero. Capture is `C` — from anywhere." with a
live Kbd glyph and capture-streak spark. **Degraded:** unclassified rows show
"⏳ enrichment queued" ghosts; triage still works manually — types are user-settable
without the machine.

### 5.3 Knowledge (library + graph + reader)

Three-mode surface, tabbed (`1/2/3`): **Library** — virtualized table of sources/notes/
concepts (columns: title, type, importance ScoreBadge, edges count, retention if
concept, updated); FTS-backed filter bar. **Graph** — GraphCanvas focused on selection,
right rail shows EntityPeek-pinned detail of the selected node. **Reader** — imported
document with extracted-concept sidebar; selecting text offers "→ note / → flashcard /
→ link to…" (`Cmd+L`).
**Keyboard flow:** `/meridian` in palette → Enter → Library row → `Space` peek → `G`
(within peek) jumps to Graph focused there → arrows walk edges. **Empty state:** the
teaching moment for import — a drop zone covering the canvas: "Drop a markdown file or
folder of notes. NEXUS will extract concepts, link them, and schedule what's worth
remembering. Or press `C` to write your first note." with a "try with sample corpus"
button (bundled local demo data, deletable). **Loading:** graph shows cached-position
dots immediately, force-settles in the worker (`settle` spring); Library rows never
skeleton (SQLite reads are sync-fast) except on cold boot.

### 5.4 Execution (goals cascade → board → planner)

Left: **goal cascade** — collapsible tree (Goal → Project → Milestone), each node with
priority ScoreBadge and progress bar. Center: **KanbanBoard** of the selected scope
(columns = Task FSM states: backlog / planned / active / review / done). Right rail
(toggle `P`): **planner** — today + next 2 days as capacity-aware slots (capacity from
Cognitive OS index); dragging or `Shift+→` schedules a task into a slot.
**Interactions:** board is the workhorse — full §3.4 kanban keys; `F` on a card starts
FocusTimer; a card with no path to an active goal shows a subtle "⚑ leads nowhere" flag
(wasted-effort detection). **Keyboard flow:** `G E` → `J/K/H/L` select → `Shift+L`
advance state → `F` focus. **Empty state:** single input: "Name one goal you're serious
about." → on save, Planner agent proposes the decomposition in an ApprovalGateDialog —
the empty state *is* the first agent demo. **Degraded:** priority scores show floor-only
rings; decomposition button queues ("Planner will run when the model returns").

### 5.5 Learning (concepts, reviews, mastery map)

Header MetricTiles: due today, retention (28d), learning velocity, streak. Left:
**due-review queue** (start = `R` → ReviewSession). Center: **mastery map** — the
GraphCanvas in `colorBy: "retention"` mode: bright = strong, dim = fading; weak
high-centrality concepts get a halo ring ("worth reviewing — connects to 9 things").
Right: concept detail — retention curve TrendChart (with forgetting-curve forecast band),
linked sources, card list.
**Keyboard flow:** `G L` → `R` → Space/1-4 through cards → done screen → back.
**Empty state:** "NEXUS turns what you read into what you remember. Import notes
(`>import`) or create a flashcard from any text with `Cmd+L`." plus one pre-made sample
deck (5 cards about using NEXUS — meta-onboarding). **Degraded:** SRS is fully
algorithmic (SM-2 family) — reviews work offline completely; only new-card *generation*
queues.

### 5.6 Health (habits + trends)

Top: habit grid — rows = habits, columns = last 28 days, cells = done/miss/skip dots;
streak counter per row; `Enter` on today's cell toggles. Below: TrendCharts for sleep,
energy, mood (self-reports) with EWMA lines and honest confidence bands; correlation
cards appear *only* above minimum sample size, phrased with caveats ("Weak association,
n=21 — worth watching, not concluding", doc 01 risk 6).
**Keyboard flow:** `+h` in palette → four keystrokes (sleep hrs, quality, energy, mood)
→ Enter. Under 30 seconds by design. **Empty state:** "Health data here is manual and
honest — 30 seconds a night in the Evening Review. Start tonight, or log today now
(`+h`). Have wearable exports? Drop the CSV." **Degraded:** fully functional offline
(pure algorithmic floor).

### 5.7 Business (metric dashboard + clients)

Bloomberg mode. Top band: MetricTiles — cash position, monthly burn, runway (months,
with forecast band), MRR/revenue (28d delta), pipeline value. All mono, all with
sparklines, all drillable to TrendChart + source transactions (provenance to the row
level). Center-left: **pipeline board** (Deal FSM stages). Center-right: **client
table** — name, health dot (touch-cadence model), open value, last interaction (mono
date), risk ScoreBadge. Bottom: "Executive desk" — today's highest-ROI action
(RecommendationCard) + buttons to convene CEO/CFO persona sessions (each = Cortex run
with ApprovalGate on outputs).
**Keyboard flow:** `G B` → `J/K` through clients → `Space` peek shows full relationship
timeline → `A` accepts the desk recommendation. **Empty state:** two doors, both
teaching inlets: "Import your finance CSV (`>import`) — mapping takes one minute, NEXUS
remembers it" and "Add your first client (`+` client) — pipeline, cadence, and risk
tracking start immediately." **Degraded:** all finance math is local; persona sessions
queue.

### 5.8 Decisions (log + analysis)

Left: decision journal — virtualized list, status chips (open / decided / review-due /
reviewed), review-by dates in mono. Right: analysis view for selection — options table
(per-option EV = Σ p×impact, time cost, opportunity cost vs. best alternative), the red-
team pass rendered as a distinct "Devil's advocate" block (visually adversarial: risk-
family left border), and after outcomes land: expected-vs-actual comparison.
Mature: calibration curve (stated probability vs. realized frequency, Brier score trend).
**Keyboard flow:** `+d` → structured form (option, probability, impact — Tab-through) →
`>red-team` on the draft → decide → automatic review-by follow-up appears in briefing.
**Empty state:** "Decisions logged here get expected value, a red-team, and a follow-up
you can't forget. Log one you're facing right now — `+d`." **Degraded:** EV/opportunity-
cost math is pure floor; red-team queues with a visible ghost block.

### 5.9 Memory & Inspector (the trust surfaces)

Two tabs. **Memory** = MemoryInspector (§4): browse/correct/delete/pin across the three
persistent layers; a "recently formed" section shows what the system learned this week —
trust through visibility. **Inspector** = the ADR-016 surface: four panels —
(a) *Provenance browser*: paste/arrive-from any "why?" → the full chain (events →
algorithm version + input snapshot → model calls with verbatim prompts → output) as an
expandable tree; (b) *Agent runs*: live + historical AgentRunViewers; (c) *Jobs*: queue
depth, recent runs, failures with retry buttons (ADR-005); (d) *Model spend*: per-day
cost/token TrendChart, budget caps with edit-in-place, per-task-tier breakdown, cache
hit rate (ADR-009).
**Interactions:** every "why?" affordance in the product deep-links here with the chain
pre-expanded; `Esc` returns exactly whence you came. **Empty state:** (day 1, nothing to
inspect) — a guided tour card: "When NEXUS claims something, the receipt lives here.
Nothing to show yet — go capture something and watch the enrichment jobs land." The
jobs panel makes the cold-start engine visibly *alive*. **Degraded:** Inspector is the
one surface that gets *more* interesting offline — it shows the queued work.

### 5.10 Settings

Sections (left rail, searchable): Profile & passphrase (argon2id lock, ADR-008) ·
Appearance (theme, density: comfortable/dense, reduced-motion override) · Keyboard
(full remapper with conflict detection; the §3.4 map is the source of truth) · Model &
budgets (endpoint config incl. local OpenAI-compatible servers, per-day/per-tier caps,
spend meter — the ADR-009 dials) · Notifications & thresholds (risk-flag thresholds
per module, digest times, interruption budget — the principle-7 dials) · Scoring
weights (user-adjustable priority-formula weights with a **live preview** re-ranking
their real task list beside the sliders — doc 01 risk 3) · Data (backup now /
`VACUUM INTO` schedule, import history, full export note: "your data is
`./data/nexus.db` — it was always yours") · About.
No empty state needed; every control shows its current effective value and its default.

---

## 6. Interaction principles

### 6.1 Optimistic updates with rollback

Every mutation applies to the TanStack Query cache immediately (`onMutate` snapshot →
optimistic write → render <16ms). SQLite locality makes real failure rare, so the
pattern optimizes for the common case: server confirms within ~10ms and the SSE event
reconciles cache with truth. On failure: snapshot restore + toast with the *reason* and
a retry action — never a silent revert. FSM-guarded transitions (ADR-013) validate
client-side first via the shared transition map from `packages/core`, so illegal moves
are prevented at the UI (disabled drop targets), not rolled back after.

### 6.2 Skeleton vs. spinner policy

- **Neither, usually:** local SQLite reads resolve in single-digit ms — most navigation
  renders real data on first paint. Showing a skeleton for a 8ms query is theater.
- **Skeletons** only where shape is known and wait is real: cold boot, LLM-generated
  content in flight (briefing body, agent steps), post-import recompute. Skeleton
  mirrors final layout exactly (no reflow on arrival); shimmer at 1.8s period, disabled
  under reduced motion.
- **Spinners** only inside the control that started an indeterminate action (button
  spinner during `>backup now`). Full-surface spinners are banned product-wide.
- Anything predicted > 5s (agent runs, imports) becomes a **job with a progress surface**
  (Dock chip / Inspector), never a blocked UI.

### 6.3 Streaming-text rendering

Applies to briefings, agent steps, palette-AI answers, chat: (1) container reserves
min-height before the first token — streaming may grow layout, never shift siblings;
(2) markdown renders progressively but *block-commits*: a block formats only when its
terminator arrives, so half-written tables never flash raw; (3) a 1ch pulsing caret
marks liveness (static under reduced motion); (4) `Cmd+.` stops generation, keeping
partial text with a "stopped" chip; (5) inline "why?" affordances attach only after
their sentence's block commits; (6) tokens buffer and flush at 30ms intervals —
smoothness without per-token layout thrash.

### 6.4 Proactive-but-quiet notifications

The interruption budget (doc 01 principle 7) as concrete UI law: **agents and jobs may
never open a modal, ever.** Their outputs land as (in escalation order): sidebar/Dock
badge counts → briefing digest sections → a Dock chip appearing (reviews due, agent
awaiting approval). The single exception above badge-level: a risk flag crossing a
*user-configured* threshold may show one passive toast (auto-dismiss 8s, no sound,
action = "open briefing item"). Suppressed items are visible in the Inspector
("what NEXUS chose not to bother you with") — restraint made auditable. Toasts from
*user-initiated* actions (save confirms, undo offers) are unrestricted but auto-dismiss.

### 6.5 Undo-everywhere for AI actions

Every machine-initiated or machine-proposed write (accepted recommendation, approved
agent action batch, enrichment auto-link, import) is undoable: the event store (ADR-006)
gives every change a correlation id; `Cmd+Alt+Z` pops the **AI-undo stack** (last 20 AI
actions, session-persistent), showing what will revert before confirming. Approved
agent batches revert as a unit. Undo writes a compensating event — history is never
erased (audit integrity), effects are. Every AI-caused toast carries an inline Undo.
An undone action also emits `recommendation.responded {undone: true}` — negative
training signal for the flywheel.

---

## 7. Accessibility

- **Keyboard:** everything in §3.4; no interaction exists without a keyboard path. Lists,
  boards, and the graph use roving tabindex (one Tab stop per widget, arrows inside).
  Focus order follows visual order; `Tab` never gets trapped outside dialogs.
- **Focus management:** dialogs/palette trap focus, restore to invoker on close; peeks
  do *not* steal focus (they follow selection); focus ring = 2px accent outline at 2px
  offset, always visible under `:focus-visible`, never suppressed.
- **ARIA on custom components:** ScoreRing = `role="meter"` with
  `aria-valuenow/min/max` and label "Priority 94 of 100, confidence 0.7, rising";
  KanbanBoard = `role="listbox"` columns with `aria-grabbed` drag semantics and live
  announcement of moves; ReviewSession announces card state changes via `aria-live=
  "polite"`; streaming regions are `aria-live="polite"` with announcements on block
  commit (never per token — screen-reader spam is hostile).
- **GraphCanvas fallback:** canvas is `role="application"` with a full parallel **list
  view** (`V` toggles): the same neighborhood as a nested, virtualized list — node,
  edge type, target — fully navigable and announced. The list view is a first-class
  mode (some sighted users prefer it), not an a11y ghetto.
- **Contrast floors:** text-primary ≥ 7:1 on every static surface; text-secondary ≥ 4.5:1;
  text-tertiary reserved for ≥ 14px meta text at ≥ 4.5:1 against its actual background.
  On glass, text sits on `--glass-tint-heavy` regions; a Vitest token test (ADR-017)
  computes contrast of every text/background token pair — including glass worst-case
  over the brightest permitted backdrop — and fails the build under floor. Score ramps:
  stops 1–2 never carry text; stops 3–5 are used as text only in `-subtle`-washed badges
  where measured ≥ 4.5:1.
- **Reduced motion:** `prefers-reduced-motion` (plus a Settings override) swaps every
  spring/transform for a 120ms opacity fade; sweeps, pulses, shimmers, and the agent
  glow become static state changes (agent chip shows a solid ring + "running" text).
  The mapping is centralized in `motion.ts` (`useMotionSafe()`), not per-component
  ad-hoc.

---

## 8. Perceived performance

- **Palette < 50ms:** the palette is pre-mounted (hidden) at shell boot; the command
  registry and a frecency-ranked entity index (id, title, type, importance) live in a
  client store hydrated once at boot and patched incrementally via SSE entity events
  (ADR-014) — opening the palette touches zero network and zero disk. Deep search (`/`)
  streams results in as the ADR-011 pipeline returns tiers: lexical hits paint first
  (~10ms), semantic/graph refinements merge in-place without reordering already-rendered
  rows above the selection.
- **Local-first advantage:** tRPC queries hit in-process SQLite — there are no network
  waterfalls to hide, so the UI budget is render time, not fetch time. Rule: any surface
  whose data is pure SQLite must paint real content on first frame (no skeleton), which
  §6.2 encodes.
- **Prefetch on intent:** hovering or keyboard-focusing any entity reference for 120ms
  triggers tRPC prefetch of its peek payload; EntityPeek then opens from cache. Sidebar
  route prefetch on hover; `G`-chord surfaces prefetch on the first chord key.
- **Virtualization everywhere:** every list that can exceed 50 rows (Inbox, Library,
  client table, timeline, decision journal, kanban columns) uses TanStack Virtual with
  fixed-height rows (density is a virtue twice — more visible, cheaper to render).
- **Graph scale:** force simulation in a Web Worker; positions cached in SQLite; LOD
  rendering (§4) keeps canvas draw < 8ms/frame at 2k visible nodes; beyond depth-2
  neighborhoods the UI requires narrowing, by design — comprehension and performance
  fail at the same scale.
- **Streaming buffers** (§6.3) decouple token arrival from paint. Engine-side heavy work
  never runs in the request path at all (ADR-005/019) — the UI's slowest dependency is
  the LLM, and every LLM-dependent region is designed to arrive late gracefully.

---

## 9. Open questions

No ADR conflicts. Three genuine unknowns for later phases:

1. **GraphCanvas renderer ceiling.** Canvas 2D + Worker layout is specced for ≤ ~2k
   visible nodes. If real corpora push depth-2 neighborhoods past that, the options are
   WebGL (regl or pixi — heavier dependency, better ceiling) or hard LOD caps.
   Decision needs benchmarks with realistic graphs — owner: implementation phase spike,
   before the Knowledge surface hardens.
2. **Browser-reserved keys and app mode.** Running in a stock browser tab forfeits
   `Cmd+T/W/N/L` and risks palette-key collisions in some browsers. Should first-run
   recommend installing NEXUS as a local PWA window (regains keys, dock icon,
   standalone feel) as the default posture? Zero architectural cost, some onboarding
   cost. Owner: roadmap doc (08) / first-run design.
3. **Density modes.** This spec fixes one density (13px base). Settings sketches a
   comfortable/dense toggle — but a real second density multiplies QA surface across
   every component. Ship v1 single-density and add the toggle only if requested, or
   build the toggle into tokens now while cheap? Leaning: tokens now (`--density`
   multiplier on spacing/type), UI toggle later. Owner: implementation phase.
