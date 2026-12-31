# The new look: a coin, a line and a net

**Why.** The first person who used the site found its look poor, and named a site whose look they want: near-black, large cream type, line-drawn 3D objects that move with the scroll, one accent colour, one idea per screen. The way the site works stays as it is.

**Goal.** A visitor understands the product from the picture alone: a $1 coin falls past the $0.97 line, and a net catches it. Not a goal: new features, new contract calls, or a copy of the other site's logo, globe, coins or code.

**Approaches.** Three looks were drawn (night and coin, umbrella and rain, plain finance app); the user turned to a reference of their own instead. In that language, a WebGL scene was chosen over pre-rendered video or Blender files, because it can follow the scroll and the real step, and is small. The user saw the working sample, in films and as a page, and approved it.

## Look

- Ink `#07080b`, cream `#f3efe6`, soft `#aeaaa2`, rule `#2a2a2c`, amber `#ffb43d`. Amber means the payout line, low prices, payouts and sealed values, and nothing else. Demo prices still carry the words "Demo price".
- Archivo, the font the site has: wide (112%) and 660 for headings, regular for text. Sentence case. No small labels above headings.
- Hairlines instead of filled boxes. Cream button for the one main action on a screen, outlined for the rest.
- The logo is a coin over a net.

## Scene

- One coin marked $1, four small ones behind, a net of crossing cords, and a dashed amber ring for the payout line.
- First page: the scene is pinned while three texts follow one another: the promise, the line, the payout. Then the sealed card, which turns from what the owner sees to what everyone else sees; then the open rounds.
- Guided demo: the scene follows the real step. The coin falls when the price has really been lowered, and rises when the payout has been collected.
- It is decoration: hidden from screen readers, and every fact in it is also text.
- Without WebGL, or before it has loaded, the pages work and look finished. With reduced motion, nothing moves by itself. It does not draw when hidden, off the screen, or while the browser encrypts.

## Stays

Every step, transaction, limit, check, warning and true statement; the addresses of pages; the names of buttons in the guided demo.
