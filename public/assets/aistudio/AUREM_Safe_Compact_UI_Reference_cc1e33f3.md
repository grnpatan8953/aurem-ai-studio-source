# AUREM — SAFE UI-ONLY DESIGN REFERENCE

## Purpose
This package is DESIGN INSPIRATION for the user's CURRENT WORKING AUREM project in Google AI Studio. These Stitch mockups are NOT code to deploy, NOT a replacement application, and NOT production data.

## Chosen direction
Use Signature's existing navy/champagne-gold visual palette and improved typography, combined with Modern Operational / Compact Professional's action density, button groupings and icon language. Aim for a restrained, premium, efficient Android interface—not sci-fi styling or walls of nested cards.

## Global visual guidelines
- 360/390/412dp responsive widths; no horizontal scrolling or clipping.
- Compact card padding 10–12px typically, related-control gap 6–10px; avoid long instructional paragraphs. Adapt to content, rather than rigidly forcing dimensions.
- Compact primary/secondary action buttons with clear icon + label, visually ~40–46px tall, **actual accessible touch targets minimum 44–48dp**.
- 18–20px consistent, locally available icon assets; readable 13–15px primary UI type; avoid 8px microtext used in Stitch samples.
- Use two-column action grouping where labels fit; otherwise wrap vertically with readable text. Use chips/segmented controls for mutually exclusive options.
- Navigation should preserve access to ALL existing tools and preserve route/state history. Avoid fake analytics, pointless badges, invented status, faux system status bars, and extra steps.
- Preserve clean spacing and contrast with Gujarati typography support.
- Keep existing application branding unless owner explicitly approves a logo redesign.

## NON-NEGOTIABLE LOCKED SURFACES — DO NOT TOUCH
- Actual generated CORE, NON-CORE, Notebook, Loose Grocery, Custom, Round or other board visuals: borders, price text, fonts, sizing, colors, layout, English/Gujarati positions, and paper sizing.
- Board renderer/canvas/SVG/HTML/PDF composition logic, printer/page-saver layout, physical copies and WhatsApp/PDF output.
- REG-STAT, EAN, FOCUS imports, price or stock lookup, product memory, scanner logic, Notebook OCR/camera, all automation.
- Existing application navigation behaviors, Owner Control security, authenticated sessions, Google Login, Cloudflare Workers, app permissions, offline IndexedDB data and migrations.
- All data and business functions must keep the same calls, defaults, handlers and integration bindings. Only change visual wrappers/styles and limited layout structure to adapt presentation.

## HIGH-RISK FABRICATIONS IN STITCH EXPORT TO REJECT
- The Stitch samples redraw price boards and may add extra footers or change measurements. **Reject ALL mockup board designs**; preserve the real AUREM board preview output exactly.
- Some samples incorrectly display Bansal code `2019980` rather than correct 9-digit `002019980`. Use existing corrected source logic, never raw mockup values.
- Some screens invent 'Supervisor Bypass', 'Auto-Approve', fake SKUs and status numbers. **Do not implement them.**
- Mockup buttons and links are mostly inert HTML and cannot replace original working event handlers.
- Several samples use Tailwind CDN and Google Fonts online. Do not introduce any new internet requirement in offline UI; adapt styling to existing local app resources.
- Do not copy the mockup's full-screen faux phone status bar or fixed navigation bars that cover Android controls.

## Implementation acceptance tests
1. Before/after screenshots of AUREM real Home, CORE, NON-CORE, print and tool screens at 360dp/390dp/412dp.
2. Diff verifies no board templates/renderer/logic changed.
3. Actual existing boards visually unchanged. Test PDF and printer output samples before vs after (pixel-level checks wherever feasible).
4. All original controls and automation tested; no manual steps added.
5. No horizontal scrolling, collisions, cutoff Gujarati or inaccessible buttons.
6. Existing offline data survives an install-over-update; no destructive migration or data clear.
7. The final report names every changed file, test result and untested device-only workflows. Do not claim physical QA if not done.
