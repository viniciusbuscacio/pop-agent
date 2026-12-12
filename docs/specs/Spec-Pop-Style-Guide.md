# Pop Agent — UI style guide

**Status:** normative
**Canonical detailed guide:** [`../ui-style-guide.md`](../ui-style-guide.md)
**Primary implementation:** `web/src/ui/controls.tsx`, `web/src/styles/tokens.css`, `web/src/styles/index.css`
**Related:** [`Spec-Pop-Frontend.md`](Spec-Pop-Frontend.md), [`Spec-Pop-Security.md`](Spec-Pop-Security.md)

## Product character

Pop Agent is a focused personal work surface, not a marketing dashboard. The UI
is quiet, dense enough for real work and legible on a phone. Visual hierarchy
comes from spacing, typography and surfaces—not decorative color, gradients or
competing card styles.

The same design system serves installed PWA windows, ordinary mobile browsers
and wide desktop layouts. Responsive navigation may move; the meaning and
appearance of controls must not fork by screen.

## Installer-only Windows surface

The PLA Wails setup follows the go-apps/go-installer family wizard, with shared
light/dark semantic colors, restrained native-style controls and a frameless
caption. Its static assets live in `local-access/setup/assets/`; this standalone
installer does not import the React PWA primitives or serve the product UI.
Within the PWA, the design-system authority below remains unchanged.

## Design-system authority

`tokens.css` owns themes and semantic values. `controls.tsx` is the only
production file that may render native form controls. Pages compose typed
primitives and may pass layout classes only. A page must not create a second
visual skin through border, background, radius, shadow, focus or typography
classes.

Appearance has two independent choices, both remembered per device: the
**mode** (System, Light or Dark, on `data-theme`) and the **theme** (a family of
colours, on `data-palette`). Every theme provides a light and a dark colour
map with exactly the default theme's colour keys and overrides nothing else:
radius and shadows belong to the mode. Pop is the default theme; an unknown
stored theme falls back to it. A theme is accepted only when the token test
passes its contrast floor: 7:1 for primary and secondary text on every
surface, 4.5:1 for muted text, for the accent and danger colours on the canvas
and panels, and for text on the accent. The document canvas stays white in
every theme. The browser `theme-color` follows the canvas of the active theme.

Carvão & Índigo (`charcoal-indigo`) uses a charcoal app canvas (`#181819`),
selected row (`#262627`) and input
(`#323232`) in dark mode. Assistant prose sits directly on the canvas in both modes.
Owner bubbles use white text on `#4d4de7` in both
modes; the general accent stays readable on panels and the canvas. The light
companion follows the same contrast rules. Other themes keep their existing
message and selection styling.

### Custom themes on this device

In Settings → Appearance, select a theme and use **Duplicate & edit** to make
an independent named copy. Edit either mode in the isolated preview; Cancel
leaves the app and device storage unchanged. **Save and apply** selects the
copy; a saved theme can be selected again, renamed, edited or deleted. Deleting
the active copy returns to Pop without changing mode. Switching to a built-in
removes every custom override but retains the saved copies. System mode follows
OS changes and resolves the appropriate map, including before first paint.

**Export JSON** shows a portable object for copying; **Import JSON** accepts
that same object and opens a draft, not an immediate change. An agent can
suggest a palette from a screenshot by returning this JSON to the owner:

```json
{
  "name": "Evening",
  "base": "charcoal-indigo",
  "light": {},
  "dark": { "bg": "#161618", "bubble-bg": "#4845bc", "bubble-fg": "#ffffff" }
}
```

`base` is a built-in ID; missing colors inherit from that base. Both maps are
required. Allowed keys: `bg`, `panel-bg`, `panel-hover`, `input-bg`, `screen-fg`,
`key-fg-dim`, `muted`, `titlebar-fg`, `accent`, `accent-hover`, `accent-fg`,
`bubble-bg`, `bubble-fg`, `border`, `notice-bg`, `notice-border`, `danger`,
`success`, `switch-thumb-on`. Values are opaque `#RRGGBB` literals only; never
import CSS, URLs, property names outside the list, or local IDs. The preview
identifies a failing contrast pair, mode, measured ratio and floor. Both modes
must pass before saving, including 4.5:1 for owner bubble text. Import and
storage reads are bounded and validated. Broken or missing saved selections
fall back to Pop. Names, IDs and color maps remain in browser storage and are
not included in requests. The appearance report uses only `custom`; it is not
a selectable theme for `set_appearance`. A targeted built-in change still
works, and a mode-only request retains the custom theme.

### Appearance reporting

The agent knows and can change appearance per device. The web app, the
installed app and Desktop report their theme, on-screen mode and mode choice
with each request (`x-pop-agent-appearance`), validated against the known
values; the terminal and scripts report none. Each message tells the model
what the sending device shows, and the `set_appearance` tool reads it or asks
that one tab to change. The request travels as an `appearance-change` event
naming a per-tab identifier that is never shown to the model; every other tab
ignores it. Only clients that report an appearance ask for the event-stream
version that carries it, so the terminal client never receives it and its
published bytes are unaffected. The server keeps only the last report per conversation, in memory,
and stores no appearance preference. `set_appearance` is not available in Plan
Mode.

Dark and light themes provide the same token keys. Components use semantic
variables (`--bg`, `--panel-bg`, `--screen-fg`, `--muted`, `--danger`, etc.),
never literal production colors. Radius and shadows are tokens, not local
choices.

## Interaction vocabulary

- Accent indicates selected location/state, not every primary action. The
  installer download is an owner-approved exception: use the shared `accent`
  action variant with theme foreground/hover tokens, medium size and content-fit
  width (`self-start`), not a full-width neutral card action.
- Primary buttons are raised neutral surfaces; ghost actions are flat; danger
  is text-semantic and does not turn whole screens red.
- The global `:focus-visible` treatment remains on actions and choice/navigation
  controls. Text-entry fields retain neutral borders without a focus outline.
- Disabled controls remain readable and non-interactive.
- Loading prevents duplicate submission and uses honest action text/status.
- Success/error messages use semantic status, not color alone.
- Emoji are content, not product icons.

## Primitive requirement

Pages use `Button`, `IconButton`, `Pressable`, `Segmented`, `TextField`,
`SearchField`, `TextArea`, `Select`, `Checkbox`, `CheckField`, `SwitchField`,
`RadioGroup`, `RangeField`, `FileInput`, `ModelPicker`, `Card`, `Menu`,
`MenuItem` and `CenteredScreen` as applicable.

A missing reusable shape is added as a typed primitive/variant first. Primitive
size is a prop, not competing Tailwind padding/text classes. Specialized chat,
files, markdown and streamed-tool surfaces may compose lower-level semantics
but still use tokens, focus rules and accessible interaction.

## Forms and actions

Settings uses the role-based typography scale in the detailed guide across all
sections and nested editors. Equivalent headings, labels, values, hints and
actions must match in family, size and weight. Prose editors use the normal
application font, not a smaller monospaced skin. Medium Settings action buttons
share the Add provider typography and spacing.

Labels, hints, errors and `aria-describedby` follow the shared field structure.
A field shows error instead of hint when invalid. Unlabelled toolbar fields need
an accessible name. Icon-only actions always have `aria-label` or equivalent.

Save/edit flows retain a visible Cancel path and keep forms in the page rather
than moving into side drawers. Destructive owner actions confirm when permanent
or broad; confirmation states the actual subtree/count and whether undo exists.
Recoverable actions prefer immediate feedback and undo/trash over excessive
modal prompts.

Menus are transient action surfaces with keyboard/focus behavior and accessible
names. Segmented controls represent one selected view, not unrelated actions.
Model catalogs use the searchable `ModelPicker`, with provider grouping where
catalog size requires it.

## Layout and responsive behavior

The minimum target is a narrow phone viewport without horizontal page scroll.
Touch targets, composer actions and menus must remain reachable above browser
chrome/safe areas. Long paths, model/tool names, code and URLs wrap or truncate
inside bounded containers rather than widening the page.

Wide screens may add sidebars and content width, but forms remain readable and
do not stretch into full-window text lines. Installed-window, BFCache and
viewport resize behavior must preserve the current task.

Font-size preferences scale related controls consistently. Do not mix fixed px
and rem dimensions for elements expected to remain aligned under text scaling.

## Content and language

All visible product strings use i18n resources. Labels state what will happen;
errors state what failed and the actionable next step without exposing internal
paths, stacks or secrets. Empty states explain how content appears. Technical
identifiers use monospaced treatment only when they are genuinely identifiers.

Dates, money, usage and byte quantities are formatted through shared helpers.
Raw provider/backend codes are mapped to stable user-facing language.

## Accessibility

Every interactive element is keyboard reachable and has a programmatic name.
Focus is visible and returns sensibly when menus/dialog-like surfaces close.
Pressed, selected, expanded, busy, invalid and live-status state use the
relevant ARIA semantics. Color never carries the only distinction.

Semantic headings preserve hierarchy. Lists/tables expose structure. Streamed
updates avoid continuously stealing focus or flooding assertive live regions.
Reduced-motion preferences are respected for nonessential animation.

## State completeness

Every surface accounts for applicable loading, empty, success, error,
disabled, selected/pressed, offline/reconnecting and stale-cache states. Server
snapshots remain authoritative; optimistic UI must converge or roll back.
Browser-owned PWA installation/update/permission prompts use honest fallback
instructions instead of simulated native state.

## Automated enforcement

`npm run ui:check` parses production TSX and rejects:

- raw `button`, `input`, `select` and `textarea` outside `controls.tsx`;
- hand-written `role="menu"` shells;
- duplicate accent focus-border/focus skins;
- visual skin utilities passed through protected primitive `className`;
- literal hex colors in production TSX.

The check runs before TypeScript and in the full gate. Primitive behavior and
accessibility need component tests. Responsive overflow, touch reachability,
safe-area behavior and real assistive technology require browser/device review;
DOM tests alone do not prove them.

## Change checklist

Before shipping a visual change:

1. reuse an existing primitive/variant or add a typed reusable one;
2. use semantic tokens in both themes;
3. put visible text in i18n;
4. cover loading/empty/error/disabled/selected states;
5. verify keyboard, accessible naming and focus lifecycle;
6. check narrow phone, installed-window and wide layouts;
7. check long real content and larger font preference;
8. update `docs/ui-style-guide.md` when the system changes;
9. run UI checks, focused tests and the full gate.

Contextual actions use `ContextMenu` and the shared `MenuItem` primitive. Cursor menus use fixed viewport positioning through a body portal with an 8px edge inset, bounded height/width and scrolling; they retain the existing menu typography, panel tokens and focus treatment. Destructive actions appear last, separated by a rule. Overview cards reserve space for a visible overflow control rather than hiding all actions behind right-click.
