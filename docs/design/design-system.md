# XVOIS design system

The values live in `apps/web/app/globals.css`. The scales are closed: a Tailwind size that is not listed there does
nothing. `apps/web/test/design-rules.test.ts` rejects one-off sizes, spacing, corners, shadows and gradients.

## Direction: the signed price is the product

XVOIS turns a price on a page into a price that can be checked. So the interface has one memorable object, the quote
slip, and everything around it is quiet.

- **The signature is drawn from its own bytes.** Each of the 64 bars is one byte of the Ed25519 signature. Every quote
  has its own pattern, and an unsigned price is a flat line. Use the drawing only where a signature exists.
- **Teal means proven.** Signed, checked or complete. Buttons, links, selection and focus are ink.
- **A page title names the page.** It uses the same words as the menu. Only the home page makes a promise.
- **Nothing appears before it is useful.** No empty panels, no result area before there is a result.

## References

[VoiceOS](https://www.voiceos.com) sets the look. The owner chose it on 23 December 2026.

| From VoiceOS | Here |
| --- | --- |
| Centred, large, light titles | `Page` titles, weight 500 |
| A header that follows and narrows to a tray after scrolling | `SiteHeader` |
| Pill buttons, large corners, soft shadows in place of outlines | `Button`, `shadow-panel` |
| The product shown on a pale blue area with very large corners | `Stage` |

Left out: the sky photos, moving rows of logos and quotes, glass effects on content, and gradients. Our stage is flat.

Other lessons: [Parallel](https://parallel.ai) and [Linear](https://linear.app) show the working product right after the
title, [Mercury](https://mercury.com) gives the most space to the number that matters, and
[Stripe Docs](https://docs.stripe.com) keeps one grid for every page.

XVOIS has no voice feature today, and the site blocks the microphone. From voice products we took only the principle that
the interface steps back until it is needed.

## Type

Mona Sans, one family. `display` (weight 500, tight) is for page titles and prices only. Weights: 400, 500, 600. Poppins 600
sets the logo name and nothing else.

| Token | Size | Use |
| --- | --- | --- |
| `text-figure` | 38 to 60 | The total of a quote, the promise on the home page |
| `text-title` | 34 to 48 | Page title |
| `text-heading` | 20 | Section title |
| `text-lead` | 18 | The sentence under a page title |
| `text-body` | 15 | Everything else |
| `text-field` | 16 | Text typed on a phone. Smaller text makes the phone zoom in |
| `text-note` | 13 | Help, dates, IDs |

### Until the font has loaded

People first see `Mona Sans Fallback`: Arial with the width and height of Mona Sans. Without it, lines broke at other words when
the font arrived, and the home page moved. Mona Sans gets wider as it gets bolder, so `globals.css` has one entry for each weight.

| Weight | Drawn with | `size-adjust` |
| --- | --- | --- |
| 400 | Arial | 104% |
| 500 | Arial | 106% |
| 600 and up | Arial Bold | 100% |

`size-adjust` is the width of English text in Mona Sans, compared with Arial, measured in Chrome. The height comes from the font
file (ascent 1090, descent 320, 1000 units), divided by `size-adjust`. Measure again when the font changes. A device without Arial
uses its own font, as before.

## Page names

A page sets only its own name, such as `Account`. The layout adds `| XVOIS`. The home page and the 404 page write the whole title.

## Colour

| Token | Value | Meaning |
| --- | --- | --- |
| `ink` | `#10252b` | Text, main button, links, selection, focus |
| `muted` | `#536167` | Supporting text |
| `line`, `line-strong` | `#dbe3e4`, `#7d8f94` | Dividers; outlines of fields and panels |
| `surface`, `canvas` | `#ffffff`, `#f3f6f6` | Page; quiet insets |
| `stage` | `#e5eff8` | The one area that holds what the page is about |
| `teal`, `teal-ink`, `teal-tint` | `#00697a`, `#0f4b55`, `#e2f3f4` | Proven |
| `copper`, `copper-tint` | `#8a4b12`, `#fbf0e2` | Needs attention |
| `danger`, `danger-tint` | `#b3261e`, `#fceeed` | Error or failed check |

Text has a contrast of at least 4.5, and field outlines at least 3. `brand.test.ts` checks this.

## Page templates

Every page uses one of these. They draw the `<main>` and the `<h1>`, so no other component does.

| Template | Shape | Pages |
| --- | --- | --- |
| `Page` | Bar, centred title, footer | 404. The home page has its own title |
| `AppShell` | Menu on the left, title on the left, one main action next to it | `/sites`, `/account`, and `/sites/<domain>` through `Dashboard` |
| `FlowPage` | Bar, steps, way back, one task | `/sites/new`, `/signin`, `/oauth/authorize`, and `/sites/<domain>` before the agent is live |
| `ToolPage` | Bar, breadcrumb where a page has one above it, input and result | Quote desk, agent pages, deals, `/search`, demos, `/developers` |

- **Loading and errors stay in the same template,** so the frame does not change under the reader. `lastState` in
  `sites-client.ts` tells the page of an agent which one to start with.
- **Steps:** Your website, Preview, Prove the domain, Approve and go live. A phone shows the name of the current one only.
- **Navigation** is in `lib/site-nav.ts`. One destination has one name everywhere.
- **Bar:** what everybody can use is next to the logo. What depends on the session is at the other end, so it moves nothing
  when it comes in. Its button is `secondary`, because the main action belongs to the page.
- **Small screens:** `MobileMenuButton` and `MobileMenuPanel` open the menu, below 640 on public pages and below 1024 for owners.
  The page behind is `inert`, and Escape gives the focus back to the button.
- **Sidebar:** only the menu of the agent scrolls when the window is short. The logo, the website and the account stay in place, and the
  list of websites lies over the menu.
- **Keyboard:** the first stop on every page is "Skip to the content".

### The home page

- **One example from start to end:** `software.example`, Team plan, 50 users. Everything made up is inside `data-example` and is
  labelled. The agent of this site leaves those parts out, and `home.test.tsx` checks it.
- **Prices of an example use `ExampleText`.** Without it our own reader takes them for offers.
- **`HomeSection`** draws every part. `band` gives it the canvas background from edge to edge, and only the home page has bands.
- **Several stages:** each example has its own. The words of the seller's agent have the same colour.
- **Scenes:** every example that moves is a scene (`useScene`, `SceneFrame`). The words next to it never move. See Motion.
- **Logos of AI products** are in `lib/agent-brands.ts` and nowhere else. Files come from their owners and stay unchanged. The text
  around them is neutral: no "partner", "trusted by" or "compatible with". Each sign is in a small circle of the same size.
- **Claims:** only what works today. Deals appear only while `XVOIS_DEALS` is on.

### The main action

- **One per page.** It uses the `default` button. Everything else is `secondary` or `ghost`.
- **What waits comes first.** On Overview the button belongs to the most urgent thing. "Open the agent's page" is there only when
  nothing waits.
- **A long form keeps its button in view.** In the setup a phone always shows "Approve and go live". In Prices and in Pages & facts
  the bar appears with the first change and says "Not saved yet." Mark such a bar with `data-bar`, so a field that takes the focus
  is not hidden below it.
- **Settings and Account have none.** Their choices are equal, and some of them delete things.

## Space and layout

- **Steps:** 4, 8, 12, 16, 24, 32, 48, 64, 96.
- **Container:** 1120 wide, with 16 at the sides on a phone and 32 from 640. The header, pages and footer all sit in it.
- **Columns:** `Section` and `Split` give one third and two thirds from 1024. Below that everything is one column.
- **Next to the menu:** `max-w-app`, 960, for the content of the owner's pages. Text in it keeps `max-w-measure`.
- **Reading width:** `max-w-measure`, 608. Forms under a page title use it too, centred.
- **Between sections:** 64 on a phone, 96 from 640. No lines.
- **Header:** sticky, always 64 high. `AppShell` hides it and the footer. The page keeps space for the scrollbar, so nothing moves between pages.
- **Breakpoints:** `sm` 640 and `lg` 1024. There are no others.

## Shape

Buttons and choices are pills. Fields and rows have a radius of 14, panels 24, the stage 40. `shadow-panel` lifts a panel,
row or button. `shadow-overlay` is for dialogs and toasts. The stage holds one panel. Never put a panel inside a panel.

## Components

| Component | Use |
| --- | --- |
| `Section`, `Split`, `Stage` | Layout of a public page |
| `Block` | A part of a page in `AppShell`: title, sentence, content |
| `Dashboard`, `TabLink` | The menu of one running agent in `AppShell`, and a link from one menu to another. It folds to icons from 1024 |
| `StepBar`, `Breadcrumb` | Where the person is. They come with `FlowPage` and `ToolPage` |
| `Button` | `default` once per task, `secondary` for the rest, `ghost` for quiet controls |
| `Field`, `Choices`, `Textarea` | Every form. `Field` connects the label, help and error |
| `SelectRow` | A list where one item is open |
| `Fold` | A closed part of a form. Its line says what is set inside, so nothing important is hidden |
| `Badge` | A state in one or two words, never a category |
| `Notice` | A message inside a page. `Toast` is for the result of an action |
| `CopyField` | A value to copy exactly. It is shown in full |
| `Modal` | A question that must be answered first. It keeps the focus and closes with Escape |
| `QuoteSlip`, `SignatureStrip` | A price that is or can be signed |

### Cards of websites

`/sites` shows each website as a card. All cards in a row have the same size, and as many fit in a row as there is room for.

- The picture is the one that the website chose for links to it: `og:image`, or else `twitter:image`. Its place is always
  1200 by 630, so a card does not move when the picture arrives. A square logo or a small picture is shown whole, on white.
- Without a picture, the same place shows the first letter of the name on `stage`.
- The browser gets the picture from `GET /api/sites/{domain}/picture`, only for the owner. XVOIS reads it with the guarded
  client, follows robots.txt, takes at most 4 MB, and trusts the bytes and not the type that the website claims. No SVG.

### Links to our pages

A link in a chat shows the ribbon of the logo: the question comes in from the left, the ribbon folds, and the answer leaves on the
right. It is not a card with a logo, a title and a text.

- **Every page has its own words and picture**, from `lib/server/share.ts`. A new page calls `sharePage`, and `share.test.ts` checks it.
  The page of an agent shows up to three approved prices, with every cost that may be added and the day on which they were valid.
- **Nothing private.** Pages of an account, deals and checkouts have a general picture. Where the address holds a secret or a choice,
  the page names no address of its own, so a link keeps all of it.
- **Motion only where it works.** Slack and Discord get a GIF of 800 by 420, everything else a PNG of 1200 by 630. The GIF starts and
  ends with the complete picture and stops after three rounds. An old price is gone before the next question can be read.
- **Letters:** the picture draws Latin letters only. A name in another script gives way to the domain, so no font comes from elsewhere.
- **Chats keep pictures.** The address has a version made from the words. Raise `DRAWING` when the drawing changes.

## States

- **Hover:** a darker fill or outline. **Focus:** a 2px ink outline, the same everywhere.
- **Disabled:** grey, and only when the reason is visible. Otherwise keep the button on and explain the problem.
- **Loading:** the button says what is happening. **Empty:** say what is missing and what to do.
- **Touch:** controls are 44 high on a phone. A link on a line of its own uses `LINE_LINK`. Links inside a sentence stay as they are.
- **Motion:** only to explain an order or a change of state, never as decoration. It is off when the visitor asks for less motion.

| Token | Time | Use |
| --- | --- | --- |
| `duration-quick` | 150 ms | Colours and outlines that answer the pointer. The default |
| `duration-move` | 250 ms | Something that changes its place, size or state |
| `duration-enter` | 500 ms | Something that is drawn once, such as a verified signature |

The scenes on the home page are the exception. They loop while they are in view,
and follow these rules:

- One list of beats and one clock per scene (`useScene`). Anything that moves reads that clock, so stopping it stops everything.
- Movement is a `Track` in `lib/*-scene.ts`: pairs of a time and a value. It ends where it starts, so a round never jumps.
  Something that people read on its way uses `"glide"`: quick at both ends and slow in the middle.
- The server sends the finished picture. It stays that way with less motion or without scripts.
- No pause button. A scene waits out of view, in a hidden tab, and while someone reads a step, and it stands still for people who ask for less motion.
- Only `transform` and `opacity` move, and lines to come already take their place, so the page never shifts.
- Screen readers get one summary per scene.

Every movement uses `ease-out`. The test rejects other times and curves.

The pages in `apps/cli/browser` are served without the website, so they keep a copy of the colours. A test compares them.
