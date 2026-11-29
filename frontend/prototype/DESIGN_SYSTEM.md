# Reonic-Aligned Design System — Site Visit Copilot

Derived from `reonic.com` production stylesheets (`GeistSans`, `offblack`, `--reonic-*` brand variables) and the Reonic installer platform UI (Offers, Planning Review, Customise Pages, Finalize Offer / Reonic AI, CRM Kanban, and German Field Checklist).

---

## 1. Design Principles

1. **Border-First Precision over Heavy Chrome:** Surfaces separate via crisp `1px` cool-zinc borders (`#e5e7ec`) on an alabaster canvas (`#f8f9fb`) with whisper-light `1px–2px` shadows—keeping dense technical checklists calm and legible outdoors or indoors.
2. **Domain-Coded Rounded Squares:** Renewable technologies use compact `6px`-radius solid icon tiles with white glyphs and soft-tinted metric pills (`Solar` amber, `Storage` green, `Heat pump` slate-blue, `Grid` dark-slate).
3. **Solid Emerald Completion:** Completed checklist rows and segments use solid green `6px` rounded-square check tiles (`#1ea34a` with white checkmark), matching Reonic's field installation checklists.
4. **Warm Coral-to-Amber exclusively for AI (`Reonic AI`):** Primary user actions and selections are always Action Blue (`#2f73f6`). Warm coral-orange (`#ea5444 → #f5a638`) is reserved strictly for Copilot/AI badges, unconfirmed AI extractions, and voice/AI assistive controls.

---

## 2. Color Tokens (`:root`)

### Surfaces & Neutrals
| Token | Value | Role |
|---|---|---|
| `--bg` | `#f8f9fb` | App / stage canvas (Planning & Kanban background) |
| `--surface` | `#ffffff` | Primary card, header, modal, and sheet surface |
| `--surface-subtle` | `#fbfcfd` | Table/section sub-headers and subtle row hover |
| `--surface-muted` | `#f2f4f7` | Segmented control tracks, neutral pills, skeleton base |
| `--line` | `#e5e7ec` | Default `1px` card border & row divider (`zinc-200`) |
| `--line-strong` | `#d0d5dd` | Form input border, secondary button border, empty status box |
| `--ink` | `#1b1d20` | Primary text & dark toast/snack surface (`reonic offblack`) |
| `--ink-secondary` | `#3f4450` | Supporting labels & active navigation text |
| `--ink-muted` | `#6b7280` | Secondary descriptions, timestamps, metadata (`zinc-500`) |

### Action Blue & Brand
| Token | Value | Role |
|---|---|---|
| `--primary` | `#2f73f6` | Primary CTAs (`Save & continue`, `Finalise & publish`), active radio/checkbox/switch |
| `--primary-hover` | `#2360db` | Primary button hover state |
| `--primary-soft` | `#eaf2ff` | Active selection fill, info pills (`2 Variants`, `81%`), icon tiles |
| `--primary-border` | `#bfd6ff` | Subtle border on soft-blue badges & outlined primary actions |
| `--primary-ink` | `#1d58ce` | Ghost/link button text and info badge foreground |
| `--reonic-navy` | `#071b71` | Brand navy accent (`reonic.com` deep blue) |

### Clean-Tech Domain Palette
| Domain | Solid Tile | Soft Pill Bg | Soft Pill Ink | Usage |
|---|---|---|---|---|
| **Solar PV** | `#f2ab0c` | `#fef5d6` | `#855800` | PV block icon tile, `PV` / `kWp` chips |
| **Storage (Battery)** | `#18b955` | `#e2f8eb` | `#117036` | Battery chips (`kWh`), self-sufficiency pills |
| **Heat Pump** | `#4a5685` | `#eaeef6` | `#333e63` | Heat pump block icon tile (`--reonic-blue`), `Heat pump` chips |
| **Grid / Electrical** | `#343844` | `#eef0f4` | `#2c303b` | Grid registration block icon tile, `Wallbox` chips |

### Semantic Status
| State | Solid | Soft Bg | Border | Ink |
|---|---|---|---|---|
| **Success / Filled (`ok`)** | `#1ea34a` | `#e2f7ea` | `#b7ebc9` | `#136c32` |
| **Warning / Missing (`warn`)** | `#e58a0a` | `#fef3de` | `#f7d9a4` | `#9c5700` |
| **Danger / Conflict / Hazard (`bad`)** | `#e03131` | `#fdecec` | `#f6c3c5` | `#b92525` |

### Reonic AI Signature Tokens
| Token | Value | Role |
|---|---|---|
| `--ai-start` | `#ea5444` | Reonic AI coral-red start (`--reonic-red` family) |
| `--ai-mid` | `#f07d3e` | Midpoint warm orange |
| `--ai-end` | `#f5a638` | Reonic AI warm amber end (`--gradient-color-2` family) |
| `--ai-grad` | `linear-gradient(100deg, #ea5444 0%, #f07d3e 52%, #f5a638 100%)` | AI banners, badges, and primary AI moments |
| `--ai-soft` | `#fff3ef` | AI confidence pill (`✨ Likely`), AI reasoning box, voice assist button |
| `--ai-border` | `#f9cbc0` | Dashed unconfirmed AI option border & AI pill border |
| `--ai-ink` | `#c43c29` | Unconfirmed AI value text & `✨` icon tint |

---

## 3. Typography

- **Font Stack:** `'Geist', 'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif`
- **Numeric Alignment:** `font-variant-numeric: tabular-nums` on timestamps, counters (`43/55`), measurements, and readings.

| Token / Class | Size / Line | Weight | Tracking | Usage |
|---|---|---|---|---|
| `.h-lg` | `22px / 28px` | `600` | `-0.02em` | Top-level screen heading (`Your visits`, `Sent to planning`) |
| `.sheet-h .title` | `16px / 22px` | `600` | `-0.015em` | Bottom-sheet & modal titles |
| `.blk-h`, `.gsec-h` | `15px / 22px` | `600` | `-0.01em` | Domain block headers (`PV`, `Heat pump`, `Grid registration`) |
| `.title` | `14.5px / 20px` | `600` | `-0.01em` | App bar title, segment title, visit customer name |
| Body (default) | `14px / 20px` | `400` | `0` | Checklist questions, inputs, transcript text |
| `.body-m` | `14px / 20px` | `500` | `0` | Interactive row labels, buttons, option text |
| `.small` | `13px / 18px` | `400` | `0` | Answers, descriptions, secondary metadata |
| `.caption`, `.badge` | `12px / 16px` | `500` | `0` | Status pills, chips, confidence tags, dock labels |

---

## 4. Geometry, Spacing & Elevation

- **Radii:**
  - `--r-sm: 6px` — Status check squares (`.sdot`), domain icon tiles (`.blk-ic`), badges, chips, segmented buttons
  - `--r-md: 8px` — Buttons (`.btn`), text inputs, choice rows, thumbnails
  - `--r-lg: 10px` — Cards (`.card`), feed items, banners
  - `16px 16px 0 0` — Bottom sheets (`.sheet`)
- **Touch Targets:** Minimum `44×44px` on all field-interactive buttons, icon buttons, and checklist rows.
- **Shadows:**
  - `--sh-xs`: `0 1px 2px rgba(27, 29, 32, .04)` (secondary buttons)
  - `--sh-card`: `0 1px 2px rgba(27, 29, 32, .04), 0 1px 3px rgba(27, 29, 32, .03)` (cards)
  - `--sh-btn`: `0 1px 2px rgba(35, 96, 219, .24), inset 0 1px 0 rgba(255, 255, 255, .16)` (primary blue CTA)
  - `--sh-modal`: `0 16px 36px rgba(15, 23, 42, .14), 0 2px 6px rgba(15, 23, 42, .06)` (sheets & floating snackbars)

---

## 5. Key Component Patterns

- **Checklist Status Indicator (`.sdot`):** `22×22px` rounded square (`6px` radius). Filled state uses solid `--ok` (`#1ea34a`) with white checkmark; open state uses `1.5px solid var(--line-strong)` on white; warning/conflict/review use semantic soft fills with matching `1px` borders.
- **Domain Section Header (`.blk-h`):** `24×24px` rounded-square solid domain tile (`.blk-ic.solar`, `.blk-ic.hp`, `.blk-ic.grid`) + `15px/600` label.
- **Segmented Control (`.seg-ctl`):** `#f2f4f7` recessed container with `1px solid #e5e7ec` border; selected tab floats on `#ffffff` with `--sh-xs`.
- **AI vs. Human Confirmation:** AI-extracted choices use `1px dashed var(--ai-border)` on `#fff` with a warm `--ai-soft` `✨ Likely` / `✨ Unsure` badge; once confirmed or edited by the consultant, they lock into solid `--primary` (`#2f73f6`) with `--primary-soft` fill.

---

## 6. Uncluttering & UX Principles Applied

1. **Progressive Disclosure & Signal Detection:**
   - Live capture replaces multi-bar top chrome with one unified header (`Back`, customer title, tappable `Recording` pill with on-demand audio/language drawer, and `Review`). Offline badges appear only when connectivity is lost.
   - Pre-visit hardware checks collapse into a single ready-strip (`Camera ready · Mic ready`) with an optional `Test` toggle, expanding automatically only if microphone access is blocked.
   - On `ItemSheet`, secondary override tools (`Ask specialist`, `Send later`, `Doesn't apply`, `Request from homeowner`, `Flag risk`) stay hidden behind `More options` once an item is answered.
   - On `GapsScreen` and `HandoffScreen`, low-risk auto-filled answers, deferred items, open optional fields, and completed domain blocks fold into quiet `<details>` accordions so urgent gaps and signature pads remain immediately visible above the fold.
2. **Von Restorff & Single Primary Action:**
   - During live walkthroughs, the thumb-zone Camera shutter is the sole Primary Blue focal point; `Review` remains secondary until the walkthrough concludes (`Goal-Gradient`).
3. **Forms & Gestalt Grouping:**
   - Because 48 of 55 items are required, required asterisks (`*`) are omitted and only the few optional fields carry a quiet `Optional` tag.
   - Settled checklist rows rely on the left emerald `StatusDot` and clean subtitle without duplicating right-hand status pills; inline risk indicators summarize hazards in one line while keeping full details inside the item sheet and `Risks` tab.
   - Spacing follows Gorbunov's internal-external rule (`24px` between domain blocks, `8px` between segment cards, softer `--line-soft` hairlines inside cards), sentence-case subheadings, and WCAG 2.2 AA contrast (`--ink-muted: #555d6b`, `scroll-padding` for unobscured keyboard focus).
