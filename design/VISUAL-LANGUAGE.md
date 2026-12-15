# Still's visual language

The intent behind all of it is in `~/Projects/still-ecosystem/PHILOSOPHY.md`; read that first.

This is how anything in the Still family looks, moves and speaks: the
browser on the computer, Still on the phone, and whatever comes next. The
numbers live in `design/tokens.json`. `firefox/DESIGN.md` is the browser's
detailed record of how these rules are applied. When a new project needs a
value, take it from the tokens; when it needs a decision, take it from here.

## The feeling

Still is calm. What you came for (a page, a picture, a conversation) fills
the space. The tool around it waits at the edges, arrives when you reach
for it, and leaves when you are done. Nothing asks for attention it has not
earned: no badges, no blinking, no colour that does not mean something.

If a screen feels busy, remove things before restyling them.

## Principles

1. **Content first.** The content runs edge to edge. Controls come to you
   when you reach for them: the bar slides in at the top edge, a card's
   close fades in when the pointer arrives, the phone's bar tucks into a
   small pill over pages with their own. A control that is always visible
   needs a reason.
2. **One solid surface.** Surfaces are solid tints (`--still-pill`,
   `--still-pill-strong`, `--still-pill-hover`). No blur, no gradients on
   surfaces, no glass effects.
3. **One edge per theme.** Light surfaces float on a small shadow. Dark and
   OLED surfaces get one quiet hairline and no shadow. Never a hairline
   plus a diffuse shadow, never inner highlights, corner shines or glows.
4. **Round.** Buttons are circles. Anything wider is a pill whose radius is
   half its height. Cards have soft corners, and every shape inside a
   shape is concentric with it.
5. **Monochrome; colour is meaning.** The interface is the text colour at
   different strengths. Colour appears only when it says something: the
   agent's green for what the agent touches, red for something wrong, a
   brand's own colours for the one that is chosen.
6. **Light, not decoration.** The current place is lit (the "soul": a
   brighter fill and full-strength title). Nothing else glows.
7. **Motion explains.** Things move to show where they came from and where
   they went, quickly, on a small set of curves and springs. Motion is
   never ambient decoration.
8. **Quiet status.** Work in progress is a shimmer through text. There are
   no status dots, no spinning marks in the chrome and no running lights
   around things.
9. **Plain words.** Short sentences people say out loud, in English and
   German from the first version.

## Colour

Three themes plus System, which follows the device and changes with it.

| Token | Light | Dark | OLED |
|---|---|---|---|
| `still-pill` (surface) | `rgba(246,246,243,.93)` | `rgba(23,25,24,.92)` | `rgba(0,0,0,.96)` |
| `still-pill-strong` (cards, panels) | `rgba(250,250,247,.96)` | `rgba(28,30,29,.95)` | `rgba(0,0,0,.98)` |
| `still-pill-hover` | `rgba(255,255,252,.97)` | `rgba(36,39,37,.95)` | `rgba(16,16,16,.97)` |
| `still-text` | `#252625` | `#eef0ee` | as dark |
| `still-muted` (secondary text) | `#777b78` | `#969b97` | `#8d8d8d` |
| `still-line` (hairline) | white 48% | white 16% | white 14% |
| `still-agent-rgb` | `52,128,92` deep green | `132,214,170` mint | as dark |
| `still-danger` (errors, delete, close) | `#c84646`, pressed `#a93838` | as light | as light |
| `still-switch-on` | `#34805c` | `#84d6aa` | `#1fa35c` |
| `still-canvas` (app background) | `#f2f2ee` | `#050605` | `#000` |

- Text has two strengths: `still-text` and `still-muted`. A third level is
  the text colour mixed into the surface (6% for a quiet fill, 9 to 13% for
  hover, 10% for an unlit meter step).
- Hover lifts a surface toward the text colour: 13% in light, 9% in dark
  and OLED.
- OLED is pure black surfaces and slightly brighter hairlines, nothing else.
- Colour of the agent: only on what the agent touches (its pointer, the
  ring round its aim, its permission cards, a confirmation it caused) and
  on the one place it is working (its slot's edge and title shimmer). Never
  as a glow, a tinted panel or a frame around something it is not doing.
- Purple `#8b5cf6` is reserved for Ultracode (many agents at once).
- Logos keep their own colours. In a row of choices, the others are grey at
  36% and the chosen one is in colour.
- The app icon follows the theme: a `#1D1D1E` tile with `#F1F1EE` bars for
  dark, the reverse for light, a pure black tile for OLED.

## Shape

- **Circles** for every single-action button: window controls, close, new
  chat, send, the agent dock. The bar height on the computer is 43 px
  (39 px on small windows); on the phone a touch target is at least 48 dp.
- **Pills** for anything that holds text: slots, search, the one-line asks,
  chips, model pickers, segmented controls. Radius is half the height, so
  a pill stays a pill at any size.
- **Cards** for things with a picture or several parts: 16 to 20 px
  corners. Settings groups use 12 px.
- **Concentric radii.** An inner shape's corner is the outer corner minus
  the inset: an 18 px card with a 6 px inset holds a 12 px picture; a
  46 px pill (23 px radius) holds 32 px circles 7 px from its ends. When a
  rule needs a number, derive it this way instead of picking one.
- **Empty is open.** An empty place is not a disabled control: no fill of
  its own, a dashed outline, a plus and its name ("Slot 4").
- Icons are line glyphs at 17 to 18 px, round caps and joins. Site icons
  are shown as the site made them, as sharp as can be found, with 4 to
  5 px corners at 16 to 18 px.

## Type

- Inter everywhere (bundled on the phone).
- Titles 12.5 to 13 px at weight 560 to 600; body 13 to 15 px at 400 to
  450; secondary lines in `still-muted`, 11 to 12 px.
- Numbers that change (clocks, counts, countdowns) use tabular figures.
- Sentence case. No all caps, no letter-spaced labels.
- Times in words where people read them ("Synced 3 minutes ago"), clocks
  only for a run in progress (0:53).
- No em or en dashes as punctuation: use commas, colons, full stops or
  parentheses. "·" may separate two short facts ("Done · 4 steps").

## Motion

Curves (CSS variables, the same values in Kotlin):

| Token | Curve | Use |
|---|---|---|
| `still-ease` | `.16, 1, .3, 1` | bar entrance, things sliding into place, cards arriving |
| `still-ease-out` | `0, 0, .58, 1` | fades, hover |
| `still-ease-out-strong` | `.23, 1, .32, 1` | presses settling, small glyph motions |
| `still-ease-overshoot` | `.34, 1.56, .64, 1` | small confirmations only (a check, a knob) |
| `still-ease-in-out` | `.77, 0, .175, 1` | slow two-way changes |
| `drawer` | `.32, .72, 0, 1` | panels and sheets arriving from an edge |

Springs (ω in rad/s, ζ damping): `ROOM` 30/1 (things making room),
`DROP` 24/1 (something put down or lifted into place), `FOLLOW` 62/1
(tracking a finger), `TEAR` 26/.74 (pulling something free), `POINTER`
21/.9 (the agent's pointer), `RING` 19/1.

Timings: hover 130 ms; press 70 ms in (scale .93) and 220 ms back; a lift
1.035 over 240 ms; bar entrance 430 ms, staggered 30 to 45 ms per item;
menus 190 ms; a sheet 380 ms in and 210 ms out; a card 320 ms in and
160 ms out; a confirmation lingers 2.6 s.

Rules:
- Enter on an ease-out or a spring, leave faster on an ease-in. Exits are
  about half the entrance.
- Everything is interruptible: reversing mid-way turns around from where
  it is (Web Animations or springs, never restarting keyframes).
- Animate `transform`, `scale`, `translate` and `opacity`; keep hover and
  press on their own properties so they never fight an entrance.
- Overshoot only for small things that confirm (a check drawing itself, a
  switch knob). Never on cards, sheets or text.
- Glyphs have small personalities on hover: close turns 90 degrees,
  minimize nudges down, maximize grows. One motion per glyph, no more.
- Reduced motion keeps only the fades (150 ms). Forced colours drop fills,
  shimmers and shadows and use system colours.

## States

| State | Looks like |
|---|---|
| Rest | its surface, title at rest strength |
| Hover | surface lifts toward the text colour, hairline brightens, 130 ms |
| Press | scale .93 (large surfaces .985), 70 ms in, 220 ms spring back |
| Focus | a 2 px ring of the accent at 70%, 1 to 2 px outside |
| Current | the soul: brighter fill, full-strength title, heavier weight |
| Loading or working | the text shimmers: a band of `still-text` sweeping through `still-muted`, 1.6 s, linear |
| Working on a glyph-only control | a soft band passes over its surface at the same pace (the agent's green for the agent) |
| Done | a short line saying what happened, in the text colour; an agent-caused success may draw a green check |
| Wrong | the field's edge turns the error colour and gives one short shake (320 ms) |
| Empty | dashed outline, plus, its name |

A finished state stays for 2.6 s (longer while pointed at) and then goes on
its own.

## The agent

Agents work inside Still. Their presence follows the same calm rules as
everything else:

- In the chrome, the agent borrows Still's own states in its own colour:
  a slot it works in gets a quiet green edge with a brighter band sweeping
  across it, and its title shimmers green like a page loading; its hidden
  tabs show in a circle with the site's icon and a soft green sheen while
  it works.
- On a page, it has a body: a pointer and a ring in the agent's colour,
  moving on the POINTER spring, so you can follow what it does.
- A live view of a tab you are not looking at rests as one small pill
  (the site and the step). Hover or click it and it opens upward into the
  page itself, picture first; clicking the picture takes you there. Detail
  waits until you reach for it.
- Brand marks belong where you choose a harness or talk to it (the side
  chat's header, a model picker), not on status.
- Never: glows, spinning stars, lights chasing round a shape, green on
  things the agent is not working in.

## Building blocks

- **Round control**: a circle of the bar's height on the surface, a 17 px
  line glyph, hover lift and press as above.
- **Pill**: text plus at most one or two circles inside, concentric.
- **One-line ask**: when something needs a yes or no, one pill at the top
  centre: an icon bubble, the subject in bold in a short sentence, "Not
  now" and one filled button. No titles, checkboxes or "Learn more".
- **Card**: `still-pill-strong`, one edge per theme, 5 to 6 px inset,
  content first, one caption line, controls that appear on reach.
- **Pill that opens**: a status pill that grows into its detail when you
  reach for it (hover or click): the width glides, the detail unrolls from
  the pill's edge, the corners go from half the height to the card's. The
  Still Search box growing into its suggestions works the same way.
- **Sheet / panel**: arrives from its edge on the drawer curve, content
  following 30 px behind with a stagger; a hairline only on the side that
  meets the page.
- **Segmented control**: a pill with a sliding inner pill; drag it, throw
  it or swipe the pages it controls, and it rides along.
- **Meter**: rising steps that are also the slider (Reasoning). Lit steps
  are the text colour from 62% to full; unlit 10%. No hue, no thumb.
- **Logo row**: choices as their own logos spread across the width, the
  chosen one in colour and larger on a spring, its name gliding under it.
- **Switch**: 34 by 20 px, a white knob on the overshoot curve; green when
  on (purple for Ultracode).
- **Lists**: rows in rounded groups; the first and last rows carry the
  group's corners so hover fills follow them.

## On the phone

The same language at thumb size:
- The bar sits at the bottom, five round slots in reach, and tucks away
  when you scroll down or when the page has its own bottom bar.
- Gestures are first-class: swipe between slots and between pages of a
  sheet, pull up for lists, pull down to settle. Anything you can tap you
  can usually also throw.
- 48 dp targets, system text scaling, TalkBack labels on every control.
- Loading is one thin line along a pill's foot, not a fill.

## Accessibility

- Every control has a name; icon-only buttons have a tooltip on the
  computer and a label for screen readers everywhere.
- Contrast: body and titles meet 4.5:1 on their surface in every theme;
  muted text is for secondary facts only.
- Reduced motion keeps fades only. Forced colours: system colours, no
  shimmer, no shadows.
- Keyboard: everything reachable, Esc closes the top layer, arrows move in
  groups and meters, Home and End go to the ends.

## Don't

- Blur, glass, gradients on surfaces, glows, inner shines.
- A hairline and a big shadow on the same thing.
- Status dots, badges, red counts.
- Glows, spinning marks, pulsing rings, lights chasing round a shape.
- Colour as decoration (green frames, tinted panels, coloured icons for
  plain actions).
- Square buttons, mixed radii that are not concentric.
- Titles on dialogs, "Learn more", checkboxes in a question.
- Em or en dashes in text.
- Motion that loops while nothing is happening.

## Starting a new Still project

1. Copy `design/tokens.json` (or read it) and generate the platform's
   tokens the way `design/generate-tokens.js` does; never retype values.
2. Ship Light, Dark, OLED and System from the start.
3. Build from the building blocks above before inventing a new one. A new
   one gets written down here, with the reason.
4. Check each screen against "Don't" and in reduced motion.
