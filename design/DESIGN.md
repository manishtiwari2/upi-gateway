# SmartUPI design system ("Pocket · Blue")

The chosen direction is sample 5 (`design/samples/5-pocket.html`, blue accent). It brings a consumer payments-app UX to
both the merchant and customer screens: a deep blue header band, the amount on a raised white card, a "Pay using" list,
quick-action tiles and bottom-sheet dialogs on phones. **Light mode is the default**; dark mode is supported and
chosen by the user. Samples 1–4 stay in `design/samples/` for reference only.

Brand name: **SmartUPI** (brand only; internal package names `@upi/*` stay). The colours, logo and icons are original:
no other company's logo, colours or marks.

## 1. Tokens

All raw values live in one file, `apps/web/app/tokens.css`. Components use only `var(--…)`.

### Colour – light (default)

| Token                                | Value                             | Use                                                    |
| ------------------------------------ | --------------------------------- | ------------------------------------------------------ |
| `--bg`                               | `#f4f6fa`                         | page background                                        |
| `--surface`                          | `#ffffff`                         | cards, inputs, sidebar                                 |
| `--surface-2`                        | `#f7f8fb`                         | hover rows, table head                                 |
| `--surface-3`                        | `#eef1f6`                         | avatars, progress track                                |
| `--text`                             | `#0e1525`                         | primary text                                           |
| `--text-2`                           | `#2c3547`                         | labels, secondary headings                             |
| `--muted`                            | `#5d6779`                         | hints, captions (≥ 4.5:1 on all surfaces)              |
| `--border` / `--border-strong`       | `#e4e8ef` / `#d3d9e3`             | dividers / inputs, secondary buttons                   |
| `--accent` / `--accent-hover`        | `#1f4fd1` / `#1a43b3`             | primary buttons, links, focus ring                     |
| `--accent-soft`                      | `#ebf0fd`                         | active nav item, icon chips                            |
| `--accent-text`                      | `#ffffff`                         | text on accent                                         |
| `--band-1` / `--band-2` / `--band-3` | `#0a1a4a` / `#16348f` / `#2457dd` | header band gradient (white text sits on the dark end) |
| `--success` / `--success-bg`         | `#0a7a3f` / `#e5f6ec`             | paid                                                   |
| `--warning` / `--warning-bg`         | `#8a5300` / `#fff4d9`             | pending review, countdown                              |
| `--danger` / `--danger-bg`           | `#b42318` / `#fdecea`             | errors, refunded, destructive                          |
| `--info` / `--info-bg`               | `#1d4fb8` / `#e9effd`             | pending, test-mode note                                |
| `--neutral-bg`                       | `#eef1f6`                         | expired, cancelled                                     |

### Colour – dark (`data-theme="dark"`)

`--bg #0b0f17`, `--surface #121826`, `--surface-2 #161d2c`, `--surface-3 #1c2436`, `--text #eef1f7`,
`--text-2 #cfd5e1`, `--muted #9aa4b6`, `--border #242d40`, `--border-strong #2f3a50`, `--accent #8fb0ff`,
`--accent-hover #adc5ff`, `--accent-soft #18233f`, `--accent-text #0a1430`, success `#6fdc9c` on `#10291b`, warning
`#f5c76b` on `#2c2410`, danger `#ff9b90` on `#301717`, info `#9db8ff` on `#17213d`. The bands keep their light values.

### Theme switching

- Default is **light**, even when the OS is dark. A toggle (Light / Dark / System) stores the choice in a `smartupi_theme`
  cookie. The root layout reads it on the server and sets `data-theme` on `<html>`, so there is no flash and no inline
  script (the CSP stays strict). "System" removes the attribute and `prefers-color-scheme` decides.
- `/pay` follows the same tokens; customers get light unless their OS is dark _and_ there is no cookie (System is the
  default only on `/pay`).

### Type

- Font: **Inter** (self-hosted with `next/font`, so no external font request and `font-src 'self'` stays), fallback
  `system-ui`. Numbers use `font-variant-numeric: tabular-nums`. Mono: `ui-monospace, 'Cascadia Mono', Consolas`.
- Scale: `--fs-xs 12px`, `--fs-sm 14px`, `--fs-md 15px` (body), `--fs-lg 18px`, `--fs-xl 22px`, `--fs-2xl 30px`,
  `--fs-3xl 48px` (landing headline only), `--fs-amount 40px` (checkout amount).
- Weights: 400 body, 500 table text and nav, 600 labels and buttons, 700 headings and amounts. Headings use
  `letter-spacing: -0.02em` to `-0.035em` (bigger means tighter). Line height 1.55 body, 1.05–1.15 headings.

### Spacing, radius, elevation, motion

- Spacing (4px base): `--sp-1 4`, `--sp-2 8`, `--sp-3 12`, `--sp-4 16`, `--sp-5 24`, `--sp-6 32`, `--sp-7 48`, `--sp-8 72`.
- Radius: `--radius-sm 8` (badges inside tables, QR), `--radius 12` (buttons, inputs), `--radius-lg 16` (cards),
  `--radius-xl 24` (bands, dialogs, app frame), `--radius-pill 999` (badges, segmented control).
- Shadows: `--shadow-xs` (secondary buttons), `--shadow` (cards), `--shadow-lg` (amount card, dialogs, featured plan).
  Dark mode drops shadows and relies on borders.
- Focus: `--ring: 0 0 0 4px rgb(31 79 209 / 18%)` plus the accent border on inputs. Never remove focus without a ring.
- Motion: `--dur 160ms`, `--ease cubic-bezier(0.2, 0, 0, 1)`; colour and shadow transitions only, a 1px press on
  buttons. Everything is off under `prefers-reduced-motion`.

## 2. Components

| Component         | Rules                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Button            | Variants `primary` (accent), `secondary` (surface + strong border), `danger`, `ghost`; on bands `white` and `glass`. Height 44px (52px `lg` for the main pay action). Label is a verb ("Approve payment"). One primary per view.                                                                                                                                                                 |
| Field             | Label above, hint below, error replaces hint (`aria-invalid`, `aria-describedby`). 48px input height.                                                                                                                                                                                                                                                                                            |
| Card              | Surface, 1px border, `--radius-lg`, `--shadow`. Optional title row with a right-aligned link ("View all").                                                                                                                                                                                                                                                                                       |
| Badge             | Pill with a 6px dot; tone from status: paid → success, pending review → warning, pending → info, expired/cancelled → neutral, failed/refunded → danger. Text is always the status word (never colour alone).                                                                                                                                                                                     |
| Table             | Inside a card, scroll region (`role="region"`, `aria-label`, `tabIndex=0`) with an `sr-only` caption. Head row on `--surface-2`, 12px/18px cell padding, amounts right-aligned and tabular. Customer cell may show initials.                                                                                                                                                                     |
| Dialog            | Native `<dialog>`, `--radius-xl`, `--shadow-lg`, title + one-line explanation, actions as a 2-column grid (secondary left, primary right). Below 760px it becomes a bottom sheet (grab handle, top corners rounded, full width). Content scrolls inside.                                                                                                                                         |
| Toast             | Bottom-centre on phones, bottom-right on desktop, `role="status"`, 5 s.                                                                                                                                                                                                                                                                                                                          |
| EmptyState        | Icon chip, one-line title, one sentence, one action.                                                                                                                                                                                                                                                                                                                                             |
| Shell             | Sidebar 248px: logo, workspace chip (merchant + role + plan), grouped nav with 18px icons and counts. Page header is the blue band with eyebrow (date or merchant), H1 and the Sandbox/Live segmented control; content cards overlap the band by ~52px. Below 760px the nav becomes a horizontal scroll strip.                                                                                   |
| Checkout (`/pay`) | Band with "Secure checkout" + order number, merchant initials avatar and verified tag; amount card overlapping the band; countdown pill; test-mode note; "Pay using" list (app names as text, neutral initial tiles, never real app logos); QR card; UTR form in a disclosure; sticky "Open UPI app" button on phones. Success: green band, white check with halo, receipt card with masked UTR. |
| Landing           | Blue band hero with phone mock-up, trust row, "Works with" text row, 3 feature cards, 3 plan cards (numbers from `plans/plans.ts`), FAQ, footer.                                                                                                                                                                                                                                                 |
| Icons             | Inline SVG line icons, 1.75 stroke, 20px (18px in nav, 16px inline), `currentColor`, `aria-hidden`.                                                                                                                                                                                                                                                                                              |
| Logo              | Original rounded-square mark with a rupee-style stroke; `currentColor` fill so it works on band and surface.                                                                                                                                                                                                                                                                                     |

## 3. Accessibility rules

- WCAG 2.2 AA: text ≥ 4.5:1 (≥ 3:1 for 24px+ or 19px bold). Checked for every token pair in light and dark; white text
  on the band only sits on `--band-1`/`--band-2` areas.
- Every interactive element has a visible focus ring; touch targets ≥ 44×44px (48px on `/pay`).
- Status is never shown by colour alone (badge text, icons with labels).
- Pages work at 375px with no horizontal page scroll; wide tables scroll inside their own region. Grids use
  `minmax(0, 1fr)`.
- Headings in order (one H1 per page); landmarks `header`, `nav` ("Main"), `main`, `footer`.
- Dialogs: native `<dialog>` with `showModal()`, focus returns to the trigger, Escape closes.
- Respect `prefers-reduced-motion`. Amounts are read as text ("₹1,249.00"), and QR codes have an `aria-label`.
- axe-core (serious/critical = 0) runs in e2e on `/`, login, overview, orders and `/pay`.
