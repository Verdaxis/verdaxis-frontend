# Design System — Verdaxis Market Radar

## 2026-09 Offer-level sustainability details

The owner withdrew the family/pathway concept and supplied-offer preview on 15 September. Keep the prior Marketplace and Orderbook layout. Do not add RCF or Advanced orderbooks; put origin, carbon intensity and certification evidence on the offer. Gasoil is excluded. Retain existing approved market IDs and honest certification labels; do not relabel RCF as Bio or infer cargo CI from an 85% price-reference basis. Fuel Oil catalog support is a separate future change, not enabled by this rollback.

## 2026-09 Forward Curve Point Tooltip

Show an anchored, transient tooltip on point hover and keyboard focus. Keep the full delivery period first, followed by the plotted price in USD/MT, its source/demo status, best bid, best ask, spread, visible order volume, and observation age. Preserve cents and distinguish missing values from zero. Reuse the console palette, tabular figures, 8px radius, and the existing body-portal pattern. Keep the tooltip within the viewport, hoverable, and dismissible with Escape. No animation or new dependency. Hover must not select a period or request slice data; click, keyboard selection, and exact Marketplace handoff remain unchanged. Verify near/far points, short/all horizons, EN/ZH, both shell themes, and narrow desktop widths. Stage this feedback for review before production promotion.

## 2026-09 Forward Curve Horizon Repair

Keep the established operator-grade market console, palette, monospace market figures, 8px grid, 8px panel radius, and flat elevation. This is a chart-readability repair, not a rebrand. Fuel buyers and suppliers must be able to compare the full delivery curve without reading overlapping dates.

The owner chose chart-only **1Y / 3Y / All** delivery-horizon controls, defaulting to All, with sparse year labels on long curves. These are future delivery periods, not historical price-action ranges. Short ranges use month/quarter ticks with the year beneath. Labels adapt to the actual panel width, not only the viewport, and never grow as the panel narrows. Keep every data point and missing-period slot; omit labels, not data. Keep full period names in point names/tooltips and the selected-period inspector. If the selected period is outside a shorter chart horizon, say so and keep All available. Matrix and exact-slice Marketplace handoff remain unchanged.

Reuse the native SVG and existing button styles; no new component library, chart dependency, drag gesture, or decorative animation. Price lines retain sky blue, selected points retain emerald plus the selection ring, and axis text uses the existing readable muted slate. Range controls have visible pressed/focus states and at least 44px touch height. Use fixed 12px chart text and a fixed-height plot with width-aware geometry; test that labels have clear horizontal separation.

Reference: owner screenshot `/tmp/cmc-6c93671777f8b62c.png`. Review 1920, 1440, 1280, 1024, and 768px widths, expanded/collapsed sidebar, EN/ZH, and light/dark shell. Keep the authenticated mobile gate below 768px. Verify reduced motion, sparse/missing data, single-point/empty curves, and selection outside the visible horizon. Do not add chart transitions during live updates.

Browser iteration: keep the chart header to the market identity and range buttons on one row. Put the missing-evidence explanation beside the legend; the long subtitle otherwise wraps the controls into a wasteful extra row at 1280px.

## 2026-09 Site Checklist Repair Contract

Preserve `.impeccable.md` and the current public maritime-market identity. This is a completeness and accessibility pass, not a rebrand. Reuse current slate surfaces, blue/green brand accents, Montserrat/Lato typography, 8px spacing, restrained radii, and existing controls. Public sticky actions use one clear action, at least 44px touch height, safe-area padding, and content clearance. Consent choices have equal visual weight and remain available after dismissal; do not cover the action or form. No new decorative motion. Respect reduced motion and keep feedback near 150–200ms. Verify EN/ZH at 390×844, 768×1024, and 1440×1000. Keep the intentional authenticated mobile gate. Use original local brand assets, useful image alternatives, and neutral completion copy that matches real submission state.

## Aesthetic Direction
Market Radar should feel like an operations console rather than a consumer favorites list. The memorable trait is a signal-board presentation: compact slice cards, crisp status chips, and event-led summaries that read like live market surveillance.

## Color System
- `--radar-ink: #0f172a`
- `--radar-panel: #f8fafc`
- `--radar-panel-strong: #e2e8f0`
- `--radar-line: #cbd5e1`
- `--radar-accent: #0f9f6e`
- `--radar-accent-soft: rgba(15, 159, 110, 0.12)`
- `--radar-alert: #c2410c`
- `--radar-alert-soft: rgba(194, 65, 12, 0.12)`
- `--radar-info: #0369a1`
- `--radar-info-soft: rgba(3, 105, 161, 0.12)`
- `--radar-quiet: #64748b`

## Typography
- Keep the existing Verdaxis dashboard stack.
- Slice headings: bold, condensed-feeling uppercase labels.
- Event text: smaller muted system text, but never below `text-[11px]`.
- Numeric deltas: monospace emphasis for benchmark and price movements.

## Spacing & Layout
- Use a dense 8px grid.
- Slice cards should read in three bands:
  1. identity row
  2. signal row
  3. pin/event row
- Prefer stacked cards on mobile and a two-column radar layout on desktop.

## Components
- `Market Radar` panel in Command Center:
  - compact stacked cards
  - active count chip
  - unread badge
  - latest event summary
- `WatchlistPage`:
  - slice-first cards
  - expandable event feed
  - nested pinned-item rows inside the slice card
- `Marketplace` actions:
  - `Track slice` as a pill button in the table row
  - `Pin listing` / `Pin bid` as a secondary ghost action
- Use existing panel primitives and Verdaxis styling; do not introduce browser-default controls.

## Motion
- Hover elevation only: 150-180ms ease-out.
- Unread badge/state transitions: 180ms.
- Expand/collapse sections: 220ms, transform/opacity only.
- No decorative looping animation.

## Premium Motion (2026-12, owner request)
Shared effects live in `src/components/motion/`. Use them; do not add a motion library to the app bundle.

- **When.** Motion answers the user or marks a result, once. No loops, except a progress ring while its action runs. Live prices, order books, trade tapes and charts hold still while they refresh.
- **Honest.** A success effect (pulse, drawn check, decoded reference) runs only after the server confirmed. No effect delays an action, a figure or a warning.
- **Money.** Swipe and drag never place, confirm, cancel or discard an order.
- **Accessible.** Everything is still with `prefers-reduced-motion`. The page text always holds the real value. Every drag or swipe has a button that does the same.
- **Cost.** Move only transform, opacity, filter or clip-path. 120-220ms for controls, up to 600ms for a result.

| Effect | Shared part |
| --- | --- |
| Pulse to confirm | `.motion-pulse` |
| Icon crossfade with blur | `IconSwap` |
| Checkmark draw | `DrawnCheck` |
| Ring to check | `RingCheck`, where the progress and the result share one place |
| Text morph | `TextMorph`, for a short status only; never a figure, a term or an error |
| Stagger | `.motion-stagger`, for the cards and offers of the newest reply; they stay readable from the first frame |
| Mask reveal | `.motion-reveal` |
| Stage the focus | `.motion-backdrop`, `.motion-dialog` |
| Number odometer | `Odometer`, for counts and past totals only; never in an order form, a review step or a live price |
| Text decode | `DecodeText`, for references only |
| Delete collapse | `foldAway` |
| Rubber band | `rubberBand` |
| Dark mode wipe | `wipeTheme` |
| Press feedback (Doherty threshold) | `.motion-press` |

## Usability Rules (2026-12, owner request)
1. **Main button, same spot.** Bottom right, last in the row, Cancel to its left. It does not move between steps or when a message appears.
2. **Labels above inputs.** A placeholder is only an example. Toolbar search and filters may use an icon and an accessible name.
3. **Errors explain the fix.** Say what to do next, beside the field or action concerned. No raw server text for a failed read. A refused write may give the server's reason.
4. **Keep the place.** `useScrollMemory` and `useEntryState` bring Back and Forward to where the user was. A refresh keeps the rows on screen; a skeleton is only for the first load.
5. **Show progress.** A submit button says what it is doing and cannot be sent twice. A flow with steps says which step it is.
6. **Selected states.** More than colour alone, and `aria-pressed`, `aria-selected` or `aria-current`.
7. **Destructive actions stand apart.** Red, away from the main button, and `ConfirmModal` asks first when the loss is real. No `window.confirm`. The dialog's way out never reads "Cancel" when the action itself is a cancellation.
8. **Empty states teach.** What will appear here, and one next step as a button where one exists.
9. **Disabled buttons say why,** in visible text linked with `aria-describedby` (a toolbar action may use an `InfoTip`). In a `ConfirmModal`, use `confirmDisabledReason`.
10. **Readable lines.** Running text uses `max-w-prose leading-relaxed`. Not for tables, labels or data.

An unknown outcome of an order or trade is never called a failure or a success: say that it is unknown and where to check.

## Design Details (2026-12, owner request)
1. **Corners line up.** Outer radius = inner radius + the padding between them. A `p-2` box around a `rounded-xl` card is `rounded-[20px]`; `p-1` tabs in a `rounded-lg` rail are `rounded`.
2. **See-through hairlines.** `border-slate-200` and `dark:border-slate-700` are translucent (set in `tailwind.config.js`), so they suit any surface.
3. **Even colour steps.** Work out hover and press colours in OKLCH, with the same lightness step for each accent, and write them as hex. The brand colours, and the green and red of buy and sell, do not change.
4. **Brand blend.** `linear-gradient(135deg, var(--brand-blend))`, or `--brand-blend-soft` behind content. Turn the angle by 180 degrees to reverse it.
5. **Icon weight.** Set centrally in `index.css`: heavier beside bold text, finer from 32 px. Pass `strokeWidth` only for a real exception.
6. **Faded edges.** `.fade-edges-x` on an area that scrolls sideways and has no border of its own.
7. **Icon swaps.** Two states of one control use `IconSwap`.
8. **Dark depth.** Page slate-900, card slate-800, menu, picker or tooltip `verdaxis-float`. Text on `verdaxis-float` is slate-400 or lighter.
9. **Full height.** `min-h-screen` for a page and `h-screen` for a fixed shell. Both leave room for a phone browser's bars. No inline `100vh`.
10. **Multiply blending.** Only for a logo on a white box. No current logo has one.

## Fewer Words (2026-12, owner request)
A screen shows names, values and actions. Explanations wait behind an `InfoTip` ("i") beside the heading or label they explain.

- **Behind the tip:** what a page, section, column or field is, how to use it, where a figure comes from, how it is calculated. This includes page subtitles inside the platform.
- **In plain sight, in one short sentence:** errors and their fix, what a form still needs, what an action will do to money, orders, access or data, declarations and consent, and "demo", "estimate" or "not verified". An empty state keeps one sentence and its button.
- **Gone:** text that repeats what is already on the screen.
- A tip is plain text under about 50 words, without links or controls. A field keeps `aria-describedby` with the tip's `id`.
- Put the tip beside a `<label>`, never in it. One tip for each heading or label at most; if most fields of a form have one, merge them into one at the section heading.
- A secondary toolbar action that is off may explain itself in a tip. A form's main button says it in plain sight.
- The public site, legal pages, sign-in pages and emails keep their text.

## Anti-Patterns
- No all-caps labels or widened letter spacing, in styles or in the text itself. Demo labels keep their capitals, so invented data stands out.
- No eyebrow line above a heading and no "Step 01" numbering. The heading says it.
- No glow, blurred orb or two-tone background. Only the brand blend is a gradient, and only where "Brand blend" above allows it.
- No negative letter spacing. No full stop at the end of a title.
- Code font only for prices in the order book, quantities in tables, and IDs. Never for sentences, dates or email addresses; figures there use `tabular-nums`.
- No stars, hearts, or consumer "saved items" language.
- No isolated watchlist page that is disconnected from Marketplace and Command Center.
- No full-width empty whitespace cards.
- No native browser select/button styling in new radar controls.


## 2026-09-07 Core Workspace Review

Audience: fuel buyers, suppliers, and market operators comparing qualified low-carbon fuel offers and confirming commercial introductions. Tone: precise, restrained, maritime-industrial. The memorable element is clear market data and accountable next actions.

Forward Curve is intentionally dark by the creator's explicit instruction. Preserve that independent dark console while retaining the shared product identity. Marketplace and Command Center continue to honor the normal app theme.

Use existing font assets and existing Tailwind/shared controls. Headings 24–28px, section titles 16–18px, actionable data 13–14px, supporting data 12px where space allows (11px minimum for dense metadata). Use tabular numbers for price/quantity and proportional type for labels; monospace is reserved for numeric data and short console metadata.

Keep an 8px rhythm, compact 8px panel/control radii, thin separators, and restrained shadows. Avoid huge CTA tiles, ornamental icons, decorative gradients, or new component libraries.

Dark console palette: retain blue-black surfaces and cyan/emerald chart accents; raise supporting text to a readable slate-blue. Use a distinct border plus background for selected cells and visible keyboard focus. Never use color as the only provenance or action cue. Preserve chart gaps and demo labels.

Use 150–180ms color/opacity transitions for state changes, disable unnecessary motion under prefers-reduced-motion, and keep data tables stable while refreshing.

Review viewports: 1024x900, 1440x1000, 1920x1080 desktop; 390x844 verifies existing mobile gate. Reference evidence lives in /home/jons-openclaw/artifacts/reports/verdaxis-review-20260907. Compare legibility and operational hierarchy against the existing screenshots; pixel matching is not the objective.


## Shared Loading Screen

Cookie preferences in the authenticated desktop app use an in-flow sidebar footer control below Settings. Match existing navigation colors and focus rings; use a named icon-only button when the sidebar is collapsed. Hide the duplicate floating control only while the desktop sidebar exists. Public footer and mobile/auth-page controls remain unchanged. Do not place consent controls over navigation or trade actions.

The workspace has no permanent floating buttons, because they cover table rows and page numbers. The Desk button is the first item of the header row, and Feedback is a side menu entry above Cookie settings. Short windows scroll the side menu below its main button.

Invented data carries `ui/DemoBadge.tsx` (or the existing market demo labels) beside its heading, with one short visible sentence that says what the data is not. Never put that label behind an info tip.

Use one centered loading mark from the HTML startup shell through route, session, and full-page data loading. Match the logo: marine blue `#24558A`, leaf green `#78AA36`, and silver `#AEB7C2`. The mark is a fuel droplet with two slow liquid flows and a small silver ripple. Keep the existing font stack, a 96px mark, a 16px gap, and a 14px status label. Use existing light/dark surfaces and readable muted text.

Use one local SVG asset and one shared stylesheet for HTML and React. Animate only transforms and opacity: a 3.2-second continuous flow and a 2.4-second ripple. Reduced motion shows a still droplet. No artificial wait, progress percentage, extra library, remote asset, or full-screen overlay during background refresh. Keep button indicators and table skeletons in their existing contexts. Review desktop, mobile startup, dark/light mode, and reduced motion.
