---
name: PDF Tool
description: A local PDF editor laid out as a dossier, where every file comes in behind its own coloured divider.
colors:
  amber: "#e0a100"
  amber-hover: "#eeb21a"
  selection-blue: "#1f4e9c"
  ink-bar: "#1d1f24"
  ink-bar-raised: "#2c2f36"
  ink-bar-line: "#4a4e57"
  bar-text: "#f4f3ef"
  bar-text-muted: "#b9bcc3"
  desk: "#e8e7e2"
  panel: "#f6f5f1"
  surface: "#ffffff"
  surface-hover: "#f1f0ec"
  surface-pressed: "#e6e5df"
  page-white: "#ffffff"
  border: "#dad8d1"
  border-strong: "#bfbcb3"
  text: "#1d1f24"
  text-secondary: "#4d5058"
  text-muted: "#62656d"
  danger: "#b3261e"
  success: "#2e7d32"
  warning: "#a86b00"
  divider-blue: "#2a5ca8"
  divider-red: "#b8322a"
  divider-green: "#2e7d32"
  divider-amber: "#e0a100"
  divider-violet: "#6a3fa0"
  divider-teal: "#00796b"
  divider-orange: "#c2560c"
  divider-magenta: "#ad1457"
  watermark-grey: "#808080"
  watermark-red: "#c62828"
  ink-bar-dark: "#141619"
  desk-dark: "#2c3037"
  panel-dark: "#1d2025"
  surface-dark: "#262a31"
  paper-dark: "#353a42"
  text-dark: "#ecebe6"
  amber-dark: "#e7b231"
  selection-blue-dark: "#8db0ea"
typography:
  title:
    fontFamily: "Archivo, system-ui, 'Segoe UI', Roboto, sans-serif"
    fontSize: "18px"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.005em"
  brand:
    fontFamily: "Archivo, system-ui, 'Segoe UI', Roboto, sans-serif"
    fontSize: "17px"
    fontWeight: 700
    letterSpacing: "-0.01em"
  page-number:
    fontFamily: "Archivo, system-ui, 'Segoe UI', Roboto, sans-serif"
    fontSize: "15px"
    fontWeight: 750
    fontFeature: "'tnum'"
  body:
    fontFamily: "Archivo, system-ui, 'Segoe UI', Roboto, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
  body-small:
    fontFamily: "Archivo, system-ui, 'Segoe UI', Roboto, sans-serif"
    fontSize: "12.5px"
    fontWeight: 400
    lineHeight: 1.45
  label-caps:
    fontFamily: "Archivo, system-ui, 'Segoe UI', Roboto, sans-serif"
    fontSize: "11.5px"
    fontWeight: 700
    letterSpacing: "0.06em"
    fontVariation: "'wdth' 78"
  status:
    fontFamily: "Archivo, system-ui, 'Segoe UI', Roboto, sans-serif"
    fontSize: "12px"
    fontWeight: 400
    fontFeature: "'tnum'"
rounded:
  page: "1px"
  sheet: "3px"
  tab: "5px"
  sm: "6px"
  md: "8px"
  dialog: "12px"
spacing:
  2xs: "4px"
  xs: "6px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  grid-column: "14px"
  grid-row: "34px"
components:
  button-save:
    backgroundColor: "{colors.amber}"
    textColor: "{colors.ink-bar}"
    rounded: "{rounded.sm}"
    padding: "0 13px"
    height: "34px"
  button-save-hover:
    backgroundColor: "{colors.amber-hover}"
  button-on-bar:
    backgroundColor: "{colors.ink-bar}"
    textColor: "{colors.bar-text}"
    rounded: "{rounded.sm}"
    padding: "0 13px"
    height: "34px"
  button-on-bar-hover:
    backgroundColor: "{colors.ink-bar-raised}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    padding: "0 13px"
    height: "34px"
  button-ghost:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.sm}"
    padding: "0 9px"
    height: "28px"
  field:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: "34px"
  divider-tab:
    backgroundColor: "{colors.divider-blue}"
    textColor: "{colors.surface}"
    typography: "{typography.label-caps}"
    rounded: "{rounded.tab}"
    padding: "0 10px 3px"
    height: "26px"
  file-row:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    height: "50px"
  dialog:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.dialog}"
    width: "540px"
  toast:
    backgroundColor: "{colors.ink-bar}"
    textColor: "{colors.bar-text}"
    rounded: "{rounded.md}"
    padding: "11px 12px 11px 14px"
---

# Design System: PDF Tool

## Overview

**Creative North Star: "The Expediente"**

PDF Tool treats merging PDFs as assembling a dossier, an *expediente*. Each file the person adds enters behind its own coloured divider, so the document under construction reads as tabbed sections rather than a grid of anonymous thumbnails. The world is office stationery: a dark ink spine-label bar across the top, a desk underneath, white sheets of paper lying on it with a real paper shadow, and saturated folder-divider colours that carry exactly one meaning, "this page came from that file".

The screen is a working tool, used for a two-minute errand or a long session, so density is moderate and every function stays in view. Hierarchy comes from the ink bar, one amber action, condensed caps for labels, and colour that identifies files. There are no hero areas, no promotional surfaces and no upsell. The one claim the interface makes about itself, "free, open source, no account, files stay on this computer", sits quietly in the status bar at every width.

Light and dark are both first-class. In dark mode the desk is lit graphite, deliberately lighter than near-black, so the white pages keep their shadow. The ink bar stays ink in both modes.

**Key Characteristics:**
- Ink bar on top in both modes; one amber Save action at its far right.
- White pages (always white) with a soft paper shadow on a paper-grey (light) or lit-graphite (dark) desk.
- Eight divider colours, one per source file, shown as square-ended top edges, name tabs and sidebar count tabs.
- Archivo throughout; condensed caps for tabs and section heads; tabular figures for page numbers and counts.
- Small radii, hairline rules, motion only for state (120–240 ms).

## Colors

A neutral paper-and-ink base with one amber action colour, one selection blue, and eight saturated divider colours that only ever identify files.

### Primary
- **Ready Amber** (`amber`): the Save PDF button and nothing else in the chrome. It means "ready to save". With nothing to save, Save becomes an outline like every other disabled bar button. Dark mode uses the brighter `amber-dark`.

### Secondary
- **Selection Blue** (`selection-blue`): selected pages (a 2px inset ring and a soft tint), the checkbox fill, focus outlines, links, the caret and native accent controls. Dark mode uses `selection-blue-dark`.

### Tertiary: the divider set
- **Divider Blue, Red, Green, Amber, Violet, Teal, Orange, Magenta** (`divider-blue` … `divider-magenta`): assigned in rotation, in the order files are added. Each has its own text colour: white on all of them except Divider Amber, which takes ink text (`#1d1f24`). Dark mode shifts each slightly for contrast on the graphite desk (CSS variables `--file-1` … `--file-8` and `--file-N-ink`).

### Neutral
- **Ink Bar** (`ink-bar`, dark `ink-bar-dark`): the top bar, and the toast in light mode. Raised (`ink-bar-raised`) for hover, Line (`ink-bar-line`) for outlines and dividers on it; Bar Text (`bar-text`) and Bar Text Muted (`bar-text-muted`) for its labels.
- **Desk** (`desk`, dark `desk-dark`): the ground the pages lie on: a neutral paper grey, never cream.
- **Panel** (`panel`, dark `panel-dark`): sidebar, selection toolbar and status bar, which frame the desk.
- **Surface** (`surface`, dark `surface-dark`): dialogs, menus, file rows and fields; Surface Hover and Surface Pressed for states.
- **Page White** (`page-white`): page thumbnails, white in both modes because they are the person's real paper. The opening sheet on the empty screen uses `--paper` (white in light mode, `paper-dark` in dark mode).
- **Border / Border Strong** (`border`, `border-strong`): hairlines and field strokes.
- **Text / Secondary / Muted** (`text`, `text-secondary`, `text-muted`; dark `text-dark` and its family): three steps of ink.
- **Danger, Success, Warning** (`danger`, `success`, `warning`): messages and destructive actions only.

### Ink on the page
- **Watermark Grey, Watermark Red** (`watermark-grey`, `watermark-red`), with Selection Blue: the three colours a watermark can be, which go into the saved PDF, so they're fixed in both modes. In the chrome they appear only as the dots that choose them. What's written on a page is black (`#000`).

### Named Rules
**The One Meaning Rule.** A divider colour means "pages from this file" and nothing else: never status, never decoration, never a category. Anything that is not a file's identity stays neutral, amber or blue.

**The Amber Means Ready Rule.** Amber appears in the chrome only on an enabled Save PDF. A disabled Save is drawn exactly like the other disabled bar buttons.

**The White Paper Rule.** Pages stay white in dark mode. Dark mode lightens the desk (`desk-dark`), never the paper, so the sheet shadow keeps reading.

## Typography

**Display Font:** none (the app has no display tier)
**Body Font:** Archivo, a variable font (weight 100–900, width 62–125%), self-hosted in `app/vendor/fonts/ui` (with system-ui, Segoe UI, Roboto fallback)
**Label Font:** Archivo at 78% width (condensed caps)

**Character:** one grotesque doing two voices: normal width for reading and condensed, uppercase, tracked caps for the labels printed on tabs and dividers. It is the lettering of a filing system.

### Hierarchy
- **Title** (700, 18px, letter-spacing -0.005em): dialog titles and the empty screen's drop instruction (650).
- **Brand** (700, 17px, -0.01em): the "PDF Tool" name in the ink bar.
- **Page Number** (750, 15px, tabular): the number under each page; it is the most important figure on a card.
- **Body** (400, 14px/1.45): controls, buttons (600) and file names (600).
- **Body Small** (12.5–13px): hints, field labels (600), file-row details, the contents list.
- **Label Caps** (700, 11.5–12.5px, 78% width, uppercase, 0.06–0.07em): divider tabs, the PDF/JPG/DOCX tabs, sidebar section heads and menu group labels.
- **Status** (12px, tabular): the status bar.

### Named Rules
**The Condensed Caps Rule.** Condensed caps are for labels printed on tabs and dividers: tab names, section heads, menu group labels. They are never used for body text, buttons or sentences.

**The Tabular Figures Rule.** Page numbers, counts, sizes and totals use tabular figures, so columns of numbers don't jitter as they change.

## Layout

One working screen. Four rows: the ink bar (title, file actions, Save at the far right), the selection toolbar (selection count, page actions, the zoom slider), the body, and the status bar. The body is a 272px sidebar beside the desk. The sidebar holds the file list (divider rows that run off its right edge), the image-page settings, then Language and Appearance.

The desk is a page grid with fixed-width columns (thumbnail size plus 26px), a 34px row gap that leaves room for the divider tabs above each row, and a 14px column gap. The person sets the thumbnail size with the zoom slider (110–320px, default 170px). The desk has 24px padding.

The status bar holds the totals at the left, then the tip (the first thing cut when space runs out), and the "free, open source, no account" line at the right at every width.

Breakpoints:
- **1180px:** the bar buttons drop their labels and the tip goes. Where the labels don't fit at a wider width, as in Spanish or Portuguese, the bar drops them anyway, and then takes the 560px form of the bar if it must: it measures itself, so no language overflows it.
- **860px:** the sidebar becomes a drawer behind a scrim and the zoom slider goes.
- **560px:** two page columns fill the width, the eleven page actions share one row, the status line takes its short form ("Free · Open source · No account"), and hover-only card actions give way to the toolbar.

Spacing steps are 4, 6, 8, 12, 16 and 24px. The 34px and 14px grid gaps are the only larger values.

## Elevation & Depth

Depth is physical and sparing. Paper casts a shadow; furniture does not. The bar, panels, toolbar, status bar and file rows are flat and separated by hairlines. Only paper (page sheets and the opening sheet) and floating layers (menu, dialog, toast, a page being dragged) have shadows.

### Shadow Vocabulary
- **Sheet** (light `0 1px 2px rgba(0,0,0,.16), 0 4px 12px rgba(0,0,0,.08)`; dark `0 1px 2px rgba(0,0,0,.45), 0 6px 16px rgba(0,0,0,.4)`): pages and the opening sheet.
- **Small** (`0 1px 2px rgba(29,31,36,.08), 0 1px 3px rgba(29,31,36,.06)`): card action buttons that float over a page.
- **Medium** (`0 8px 20px rgba(29,31,36,.14), 0 2px 5px rgba(29,31,36,.07)`): context menu and toasts.
- **Large** (`0 24px 60px rgba(29,31,36,.3)`): dialogs, the open sidebar drawer and a page being dragged.

### Named Rules
**The Real Paper Rule.** The sheet shadow is reserved for things that are paper. A panel, a row or a button never gets it.

## Shapes

Small radii and hairlines: pages have 1px corners, the opening sheet 3px, controls 6px, cards, menus and toasts 8px, dialogs 12px. Tabs have 5px top corners and a flat bottom, where they join their edge.

The signature silhouette is the divider. A page from a file carries a straight 3px top edge in the file's colour, with square top corners and no side borders, so the ends stay square. The first page of each run carries a tab with the file name, sitting on that edge and overlapping it by 3px, so tab and edge are one shape. A run that wraps to a new row repeats a short tab (34×13px, no text) on its first page there.

The file rows in the sidebar are the same object seen side-on: a sheet with its coloured count tab on the right, running off the sidebar's edge. The empty screen is the opening sheet of the dossier, with the PDF, JPG and DOCX tabs on its top-left edge.

**The Square Edge Rule.** A coloured edge is always straight and square-ended, on an element whose corners at that edge are square. A colour stripe never sits on a rounded corner.

## Components

### Buttons
Plain and solid, with one loud exception.
- **Shape:** gently squared (6px), 34px tall (28px in the small size), 600 weight, icon plus label.
- **Save PDF (primary):** Ready Amber with ink text at 700. Hover Amber Hover. On the ink bar, disabled is an outline: transparent, Ink Bar Line border, bar-text label at the shared 45% disabled opacity.
- **On the ink bar:** transparent with an Ink Bar Line hairline and Bar Text; hover Ink Bar Raised. Focus outline is amber on the bar and blue elsewhere (2px, offset 2px).
- **Secondary:** Surface with a Border Strong hairline; hover Surface Hover.
- **Ghost:** no border; Text Secondary; hover Surface Pressed.
- **Icon buttons:** 34px square, transparent, Text Secondary, hover Surface Pressed; the danger variant turns red on hover.

### Divider tab and page card (signature)
- **Card:** transparent at rest, with padding around a centred white page and its number and source caption below. Every page from a file has the 3px file-colour top edge. Hover adds Surface Hover and a 1px inset hairline. Selected adds a soft blue tint and a 2px inset Selection Blue ring. The keyboard cursor is a 2px dashed blue outline.
- **Tab:** Label Caps in the file's text colour on the file colour, 23px visible above the card, truncated with an ellipsis to the card width. It appears on the first page of each run (and as a short tab where a run wraps). Clicking it selects the whole run.
- **Caption:** the page number in Page Number type, then a 7px colour square and the file name (with "· pN" for multi-page files) in Text Muted.
- **Motion:** the tab rises in over 180ms. A rotation turns the page over 180ms (`cubic-bezier(0.2, 0.8, 0.2, 1)`). Reorders glide over 240ms and drags settle over 160ms.

### File rows (sidebar)
- **Style:** a Surface sheet with a hairline border, open on its right, where a 42px tab in the file's colour shows the page count in 15px condensed 750 tabular figures.
- **Content:** the file name (600, one line, ellipsis) and a detail line (pages · size, 12px Text Muted, tabular).
- **Remove:** a 28px icon button laid over the end of the name on hover or keyboard focus. With no hover (touch), it keeps its own column and is always shown.

### Opening sheet (empty state)
- A Paper sheet (max 600px) with the sheet shadow and the PDF/JPG/DOCX tabs on its top edge.
- Inside is a dashed drop area (1.5px `--paper-edge`, 6px radius): a plain upload icon, the 18px instruction and a muted "or click" line. Hover or a file drag turns it Selection Blue with a soft tint.
- Below it, the app's functions as a ruled two-column contents list (13px, Text Secondary, hairline rules, balanced wrapping).

### Inputs / Fields
- **Style:** 34px tall, Field background (white, dark `#17191d`), Border Strong hairline, 6px radius.
- **Hover:** border darkens to Text Muted. **Focus:** Selection Blue border plus a 3px soft blue ring.
- **Error:** a Danger line of text under the field. **Disabled:** 50% opacity.

### Navigation
The ink bar is the navigation. It holds the brand and logo at the left, file actions (Add files, Blank page), undo/redo, actions on the whole document (Watermark, Split, To images, the shortcuts key, then Print, Sign) and Save at the far right, with hairline dividers between groups. The shortcuts key and Print are bare icon buttons; Print sits with Sign and Save, the ways a document leaves the app. Below 1180px, or wherever their labels don't fit, the bar buttons show icons only. Below 560px the name, Blank page, the shortcuts key and Print leave the bar; Blank page stays in the context menu (Add blank page, Insert blank page after), and Print in the context menu (Print this page…) and on Ctrl+P.

### Dialogs, menus and toasts
- **Dialog:** Surface, 12px radius, large shadow, 540px wide (440px small), title at 18px 700, rises in over 160ms. What every use needs comes first, as plain fields; everything else is an option row.
- **Option rows:** a flat list on hairline rules, 39px a row: a drawn chevron, the name in 600, and at the far right what it's set to ("No", "Up to 10 MB", "Name, Date, Time"). The value is Text Muted at its default and Text 600 once it changes what is saved. A row opens in place, its content indented under the name; rows start closed. A choice with nothing more to set is a borderless list in the row itself. No boxes around rows, and no boxes inside them.
- **One dialog, two jobs:** saving lists its options directly. Signing puts the certificate and the stamp first, then the signature's rows, and gathers the rest in one "More options" row that names what is set in it.
- **Straighten and clean up dialog:** 940px wide. At the left, the photo on the desk colour (outlined with a hairline, not the sheet shadow: it's a photo, not a page), turned as its page is, with 18px of room around it so a corner at its edge can be taken hold of. The page's outline is a 2px Selection Blue line with a faint white glow, so it shows on dark and light photos; outside it the photo is shaded. The corners are 16px Selection Blue squares with a 2px white edge and 3px corners, like the signature placement handles, and take hold 11px beyond what they show. While one is dragged, a round 132px loupe in the top corner farthest from it shows the photo four times larger, the outline, and a ring where the corner is. Under the photo: how to do it (replaced by the note when PDF Tool can't find the page, so nothing moves), then Find the page and Whole photo as small buttons. At the right, 240px: the page as it will be, drawn white with the sheet shadow and taking the height the photo leaves; Look (three radios); Page shape (a select); one line about black and white. The footer has Back to the photo as it was at the left when there's something to go back to. While the picture is made, everything is disabled but Apply stays bright, its icon replaced by a spinning ring and its label by "Straightening…". At 760px and below the page as it will be goes beside its settings under the photo, and at 560px under it too.
- **Watermark dialog:** 720px wide, the first page it goes on at the left (the page drawn white with the sheet shadow on the desk colour, its number under it) and the plain fields at the right: Text, Layout, Colour (three radios with a 12px dot each: mid grey `#808080`, red `#c62828`, Selection Blue), Strength, Pages, and one line saying that editing software can take a watermark off. The page redraws as anything changes. Below 640px the page goes above the fields. When the pages have a watermark already, the dialog opens with it, the main button says "Change watermark", and "Remove watermark" sits at the left of the footer.
- **Context menu:** Surface, 8px radius, medium shadow, an optional Label Caps group label, 16px icons, shortcuts right-aligned in Text Muted.
- **Toast:** the ink bar's colours in light mode and light paper (`#f1f0ec`, ink text) in dark mode, so it always contrasts with the desk. 8px radius, slides in over 200ms. Errors are Danger with white text.

**The Spoken Row Rule.** Nothing is hidden without saying so: a closed row always shows its current value, so nobody opens it just to check. An error opens the row it belongs to and focuses the control to change.

### Form fields
- **Field** (preview only): a 10% tint of light-mode Selection Blue over the page, 20% on hover, with no border, so the page shows through as it will be saved. The focused field turns white with ink text and a 2px Selection Blue outline. These colours are fixed, because the page under them is white in both modes.
- **Place to sign:** the same tint with a 1.5px Selection Blue inset line and "Sign here" in 13px 600; solid blue with white text on hover.

### Tool bars: writing and the eraser (preview only)
- **Style:** a second strip of the ink bar under the preview's title, edge to edge between two Ink Bar Line hairlines, never a floating card. One shows at a time. The preview is dark in both modes, so its focus outline and slider are always `selection-blue-dark`.
- **Choices:** a 34px segmented control in an Ink Bar Line hairline; the chosen one is Bar Text with ink text (3px corners). Writing: Text, Date, a tick, a cross (icons only, named for screen readers) and Signature; below 640px they're all icons. The eraser: Box or Circle, with its size slider only for the circle. Writing's size slider is for text and marks, not for the signature.
- **Signature:** the one kept shows on a white chip, as it will on the page, then **Draw…**, **Picture…** and a bin to forget it.
- **Steady height:** what the bar says depends on the tool alone, never on what's chosen or typed on the page, so the bar never changes height mid-drag or mid-word (the page would be redrawn, and that would stop).
- **Words:** two lines, first how to erase (13px 600, Bar Text), then what becomes of the page (12.5px, Bar Text Muted). Once something is erased over a form field, the second line says that fields stay. Each fits on one line at 1280px in every language; below 1180px they move under the controls.
- **Done** is a button on the ink bar like any other: amber is for Save PDF.
- **On the page:** what's about to be erased is veiled in 45% white inside an ink outline with a light edge, so it shows on any page. What's written and chosen has a 1.5px outline in the page's blue (`#1f4e9c`, as form fields) with a white edge and a white square handle at its bottom-right corner, both with 2px corners like page marks rather than controls; text being typed has a dashed outline in that blue. Written text is pure black (`#000`) Liberation Sans, as the ink in the saved PDF. The page is always redrawn to fit the room the bar leaves.

### App icon and installer
- **App icon** (`app/favicon.svg`): an ink tile holding a paper page with three text lines and two divider tabs, amber and blue. This SVG is the source: `packaging/pdftool.ico` (16–256px), `pdftool.icns` (macOS, with its margin), `icon.png` (512px, Linux) and `logo.png` (256px) are rendered from it with transparent backgrounds. Re-render them rather than editing the rasters.
- **Windows installer:** a 92px ink header with the logo, the name in Bar Text and the version line in Bar Text Muted, over a 1px Ink Bar Line rule. The main button is flat Ready Amber with ink text. When Windows paints the window dark, the header uses `ink-bar-dark`. In High Contrast every colour returns to the system's.

## Do's and Don'ts

### Do:
- **Do** give every new surface both a light and a dark rendering, through the custom properties (`--bg`, `--panel`, `--surface`, `--text`…), never fixed hex values.
- **Do** mark anything that belongs to a file with that file's divider colour, through `--c` and `--ci`, as a square-ended edge, a tab or a small square.
- **Do** keep pages white (`#fff`) with the sheet shadow in both modes.
- **Do** keep state motion between 120 and 240ms with `cubic-bezier(0.2, 0.8, 0.2, 1)`, and honour reduced motion.
- **Do** self-host every font and asset: the Content-Security-Policy allows no outside fonts or connections.
- **Do** keep every function visible somewhere: in the bar, the toolbar, the context menu or a keyboard shortcut.

### Don't:
- **Don't** use a divider colour for status, emphasis or decoration (The One Meaning Rule).
- **Don't** use amber anywhere in the chrome except an enabled Save PDF.
- **Don't** put a coloured stripe on a rounded corner, or draw the file edge with side borders that bevel its ends.
- **Don't** give panels, rows or buttons the paper shadow.
- **Don't** make the dark desk near-black: it stays a lit graphite (`desk-dark`) so the paper reads.
- **Don't** add anything that looks like an online service: no sign-in prompts, upgrade banners, pricing, badges or upsell.
- **Don't** hide a function that is visible today to make the screen look simpler.
- **Don't** use condensed caps for sentences or buttons.
