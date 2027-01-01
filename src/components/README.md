# Components

Four homes, and which one a file belongs in is decided by two independent
questions. Where did it come from, and what is it for?

```
src/components/
  ui/    vendored from the shadcn registry, 1:1, never edited
  kit/   our wrappers over ui/ - the only thing allowed to import it
  app/   our own components, tiered by atomic design
         atoms/ molecules/ organisms/ templates/
```

The routes in `src/app` are the fifth tier, pages. Most fill a template with
organisms, reaching below them where a screen needs one part beside them, as for
a note at a screen's foot. Not all take a template: the sign-in page draws the
login form in a card, and the error screen, which cannot tell which screen it
stands in for, draws an empty state in the screen's body alone. A client
component that draws a whole screen, as `chance-screen` and `cogitator-screen`
do, sits beside its route in the page tier rather than under `src/components`. A
screen's body that only its own route draws is part of that page, and sits
beside the route rather than in `organisms/`, since it is a whole screen's body
rather than a distinct section of one, which is what the second question below
makes an organism.

## Provenance: ui and kit

`ui/` is upstream's code. Every byte is what `shadcn add --overwrite` writes,
and nothing in it is edited - not to format it, not to satisfy a lint rule, not
to drop an export nothing imports. Prettier, ESLint and knip are switched off
over it; `tsc` and `next build` are not, so what is exempt is style rather than
correctness.

`kit/` is ours. A wrapper re-exports exactly the names the app uses, which is
what keeps upstream churn in the rest from reaching a screen. Most are a single
re-export. One becomes a real component when it has something to add: `badge`
carries the `positive` and `caution` tones this app needs and base-nova does not
ship, and `alert` the `caution` one; `button` is at least 44px each way on a
touch screen, as is a link drawn as one, and spins while its action runs, which
`alert-dialog` passes on to its confirm while giving its cancel the same 44px
touch floor; `table` makes each table the container its rows fold by, lines its
cells up with a card's edge, sets its heads as every head here is set, a muted
label on the head row's rule, and fills no row under the pointer, since none is
pressed whole; `card` draws its edge as an outline under forced colours, where
the ring, a shadow, is not drawn, and so does `dropdown-menu`'s menu; `input`,
`native-select`, `dropdown-menu`'s items and `sidebar`'s menu buttons are 44px
tall on a touch screen (and `sidebar`'s below the md breakpoint in the phone's
sheet too), and the menu items and sidebar buttons rest unboxed under forced
colours, so only the focused one is boxed; `slider` draws its control 44px tall
on a touch screen, rings its thumb while the range input inside it holds the
keyboard's focus (outlined under forced colours), and outlines its track and
fills its range under forced colours; and `chart` closes its tooltip when a
finger lands outside it, and rings it while it has the keyboard's focus.

A customisation that has to survive an update belongs in the wrapper. Putting it
in the vendored file works until the next refresh silently discards it.

## Tier: the app directory

| tier         | what it is                                                   | here                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------ | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `atoms/`     | whole: one control, graphic, text, table or box              | `allowance-bar`, `balance-dates`, `cell-select`, `chart-tip`, `cma-pull`, `curve-pull`, `delta-value`, `due-badge`, `field`, `field-row`, `figure-input`, `footer-action`, `kept-note`, `landed-status`, `ledger`, `legend-table`, `note`, `panel`, `pin-bar`, `portfolio-summary`, `portfolio-sync`, `progress-bar`, `row-action`, `row-lock`, `row-opener`, `screen-body`, `screen-title`, `segment-bar`, `share-bar`, `sheet-group`, `source-dates`, `span-bar`, `span-ruler`, `spread-bar`, `step-bar`, `tile-grid`, `tornado-bar`, `worksheet`, `year-age`, `year-strip`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `molecules/` | atoms joined to do one job together                          | `age-field`, `app-nav`, `caution`, `cma-pull-menu`, `confirm-dialog`, `date-field`, `dialog-frame`, `empty-state`, `export-menu`, `figure-field`, `folded-lines`, `house-prices-pull`, `house-switcher`, `labelled-switch`, `login-form`, `milestone-chips`, `phone-nav`, `radio-choice`, `row-actions`, `scenario-banner`, `screen-tabs`, `section-header`, `select-field`, `stat-tile`, `text-field`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `organisms/` | a distinct section: a region, a dialog and its form, a chart | `account-dialog`, `account-fields`, `app-sidebar`, `balance-sheet`, `car-dialog`, `car-fields`, `cash-flow-card`, `chance-tile`, `child-list`, `cma-comparison`, `cma-worksheet`, `curve-chart`, `custom-rates`, `edit-dialog`, `employment-fields`, `expense-schedule`, `folded-cell`, `future-story`, `futures-breaks`, `futures-count`, `futures-drawn`, `futures-fan`, `futures-lasting`, `futures-outcomes`, `futures-run`, `futures-sensitivity`, `futures-wall`, `glide-chart`, `glide-path`, `holdings-table`, `house-dialog`, `house-fields`, `household-import`, `income-schedule`, `inflation-source`, `line-fields`, `loan-fields`, `milestone-dialog`, `milestone-list`, `milestone-spreads`, `money-flow`, `month-end`, `owner-list`, `performance-chart`, `plan-assumptions`, `portfolio-account-dialog`, `portfolio-accounts`, `portfolio-holdings`, `portfolio-performance`, `portfolio-quotes-dialog`, `portfolio-security-dialog`, `portfolio-transaction-dialog`, `portfolio-transactions`, `portfolio-upload`, `progress-chart`, `progress-points`, `progress-year`, `projection-chart`, `rate-set`, `sacrifice-fields`, `scenario-decision`, `scenario-menu`, `schedule-rows`, `screen-header`, `section-card`, `source-pulls`, `state-pension`, `target-allocation`, `target-table`, `tax-year-allowances`, `theme-toggle`, `track-record`, `transactions-table` |
| `templates/` | a page's layout: what goes where, not what it shows          | `app-frame`, `screen`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

A component composes what is below it, never above, and only an organism
composes beside it. Organisms may compose organisms, as the cards compose the
section card and the dialogs the edit dialog, and `bun run cycles` catches the
loop that freedom makes possible.

## Placing a new component

Ask what it is for before what it imports. The tiers are Brad Frost's, from
[_Atomic Design_](https://atomicdesign.bradfrost.com/chapter-2/), and he calls
them "a mental model" rather than a sequence, so a tier names the part a
component plays in the interface rather than how deep it sits in the import
graph. Neither its size nor its state decides: a 134-line bar that is one mark
is an atom, and a button that calls a server action and raises a toast is still
one control.

Ask these in order and stop at the first yes.

1. Does it lay out a whole page, placing organisms and knowing which goes where
   but not the content they show? It is a template, since Frost's templates
   "place components into a layout and articulate the design's underlying
   content structure", leaving the content to the page. Only a page-level layout
   is one: `app-frame` lays out the shell, the sidebar, the banner and the
   phone's tab bar the route hands it around the screen, filling nothing itself,
   and `screen` each signed-in screen inside it, its header over its body. The
   frame of a card or a dialog never is. A loading screen is still `screen`, its
   body left empty or holding what stands in while it waits, as the dashboard's
   holds its chart's frame, because Frost's pages are where a template's
   variations are articulated, and a screen still waiting on its content is a
   variation of one rather than a layout of its own.
2. Is it a distinct section of a screen or of the shell, made of several units,
   its own or slotted in by its caller? It is an organism, since Frost's
   organisms "form distinct sections of an interface", as his header holds a
   logo, a navigation and a search form. The screen's header is one, the band
   each screen opens with, and so are the sidebar, a card and what it holds, a
   run of tiles, a schedule's rows, a dialog with its form and the set of fields
   that is a dialog's body. A card's header and a dialog's frame are not, being
   the head and the frame of a section rather than sections of their own. Nor is
   a unit that does one job, however wide it runs: a nav or a row of tabs, or a
   banner, a caution, an empty state, a tile or a dialog asking one question,
   each saying one thing, as the alert that Frost's Pattern Lab files among its
   molecules does. A chart is an organism, a figure assembled from series,
   scales and markers and read through a tooltip or the keys. A single mark,
   bar, track or ruler drawn beside the words that state it is not a chart but
   one graphic, which is an atom.
3. Is it atoms joined to do one job together? It is a molecule. Frost's atoms
   are abstract until they are combined, when they "suddenly have purpose": in
   his search form the label names the input and the button submits it, so the
   three search together. It need hold no control of its own. Several controls
   acting as one are a molecule: a nav's links, a button and its menu, a row of
   tabs or chips, a pencil and a bin, a dialog's Cancel and confirm, or a
   password and the button that signs in with it. So is a label with its input,
   as a field with its control or a radio with its description, and so is a
   surface whose parts say one thing: an icon over a title and a sentence, a
   scenario's name beside the way back out of it, a label over a figure, a
   card's label, title and line, or a dialog frame's eyebrow, title, body and
   footer.
4. Otherwise it is an atom, what Frost calls an element that "can't be broken
   down any further without ceasing to be functional": one control, one graphic,
   one block of text, one table or list of the caller's rows, or one layout box.
   A glyph hidden from the accessibility tree decorates the text it sits in
   rather than being a part of its own, and a slider whose track is drawn as a
   picture, hidden the same way, is still one control. A year over the age
   reached in it is one block of text, one fact shown two ways. An atom may wrap
   one primitive, from `kit/` or from Base UI directly, to give it this app's
   grammar, or the two halves of one control, as `figure-input` wraps Base UI's
   number field, which parses and steps, and the kit's input, which draws it.
   `field` is an atom though it holds a label and a hint, because Base UI wires
   both through context to a control `field` does not own, so neither works
   apart. `field` with its control is the molecule, which is why `select-field`
   renders Base UI's `Field.Control` itself.

Then check what it imports. Frost's hierarchy is still built up, an organism
from molecules, atoms and other organisms and a molecule from atoms, so the
imports set a floor under the tier. An atom imports none of the components in
`app/`, a molecule only atoms, and an organism or a template anything below a
template, and only an organism imports its own tier. A page may import any of
them, and no component imports a page. A component can sit above the floor its
imports set, never below it, and where the role puts it below, the role missed a
unit. Either the component goes up, as a molecule that imports a molecule is an
organism, and the check runs again on whatever imports it, since one promotion
can lift the next; or, where an organism would need a template, it is drawing a
page, and the page-shaped part moves up into the route. The floor wins, because
the lint holds it and a role is judged, so a control that composes a molecule is
an organism even where it is no section of its own.

A useful check, though it only runs one way. An atom imports at most one `kit/`
wrapper. A molecule reaches the rest of what it draws through the atoms it
composes, so it imports at most two, as `login-form` does the input and the
button it signs in with; an organism imports at most three. So a proposed atom
reaching for two is probably a molecule, a molecule reaching for three is
probably an organism, and either may hold a part still to be lifted out, as the
dialog frame was out of the edit dialog. The floor is zero at every tier, so a
low count says nothing: many of the organisms import no wrapper at all, because
one built out of molecules and organisms rather than primitives, as most of the
`*-fields` and `*-dialog` here are, reaches for them at one remove. Not all are:
`house-fields` takes the kit's button beside what it composes,
`milestone-dialog` the kit's button and radio group, and `edit-dialog` gives the
dialog frame its buttons. The count is of `kit/` imports alone, so it does not
see a component reaching Base UI directly, as `figure-input` does for its number
field and `year-strip` for its slider.

If a component seems to belong in two tiers it is usually two components.

## What is enforced, and by what

A component's role is judged, by the questions above. Nothing else here relies
on being remembered.

- `no-restricted-imports` bars everything outside `kit/` from importing
  `@/components/ui/*`, bars each tier from importing a tier above it and - for
  every tier but organisms - from importing its own, and bars everything outside
  `src/app` from importing `@/app/*`: the routes are the top tier, so a server
  action lives under `src/actions` and a store under `src/store`, where any
  component can reach them.
- The same rule bars a relative import in a component, leaving `@/` as the only
  way one component names another. The tier bans are patterns over `@/…`
  specifiers, so without this one an import that reached past its tier could
  pass simply by being spelled relatively. A test keeps the relative spelling
  for its own subject, which is a reach rather than an edge.
- `bun run cycles` catches the loop that the permitted same-tier edge makes
  possible. It is oxlint rather than ESLint's `import/no-cycle`, which walked
  the import graph once per file and cost 76% of the lint's rule time.
- `.github/workflows/vendor.yml` re-runs `shadcn add --overwrite` weekly and
  opens a pull request if `ui/` has drifted from the registry. That check is
  what the style exemptions rest on.
- knip reports a wrapper export nothing imports, which is what keeps `kit/`
  narrowed to the app's actual surface.

Coverage is 100% per file everywhere except `ui/`, which is excluded because it
is not ours to cover. See AGENTS.md for the reasoning, and the `shadcn-add`
skill for taking or updating a component.
