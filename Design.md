# Design System: Haki

Visual direction derived from the reference image: a warm, editorial, high-end
legal-brand aesthetic. The goal is to make a rights/legal tool feel trustworthy,
calm, and premium — the opposite of a cold government portal or a cluttered
chatbot UI.

---

## 1. Design Principles

- **Quiet confidence, not loud urgency.** This tool deals with stressful moments (police stops, arrests). The UI should feel like a calm, competent advisor — never alarming, flashy, or cluttered.
- **Editorial, not app-like.** Borrow from print/magazine layout: generous margins, asymmetric compositions, large thin type — not dense dashboard UI.
- **Organic shapes soften an authoritative subject.** Law/justice imagery is rigid and institutional by default; the rounded blob shapes in the reference counteract that and make it feel approachable.
- **Every element earns its place.** Lots of negative space means nothing is decorative filler — icons, badges, and dividers are used sparingly and with intent.

---

## 2. Color Palette

| Role | Color | Approx. Hex | Usage |
|---|---|---|---|
| Base background | Warm off-white / cream | `#F6F2EC` | Primary page background — never pure white, always a warm cream to feel premium, not clinical |
| Primary accent | Terracotta / burnt rust | `#C1573E` | Organic blob shapes, section highlights, primary call-to-action backgrounds when not black |
| Secondary accent | Mustard / ochre | `#E3A23A` | Secondary blob shapes, small decorative accents, used sparingly as a complement to terracotta, never dominant |
| Ink / text primary | Near-black charcoal | `#1B1A17` | Headlines, primary body text, footer background |
| Text secondary | Warm gray | `#6B6660` | Supporting/body copy, captions, metadata |
| Surface / card | Pure white or near-white | `#FFFFFF` / `#FDFCFA` | Cards and content panels that sit on top of the cream background, for subtle lift and contrast |
| Dark footer/contrast block | Deep charcoal-black | `#1B1A17` | Footer, and occasional full-bleed dark sections for contrast and visual rhythm |

**Rules:**
- Never use pure white as the main page background — always the warm cream.
- Terracotta and mustard are the *only* saturated colors in the palette. Everything else is neutral. This restraint is what makes it read as premium rather than busy.
- Black/charcoal is used for buttons, nav pills, and the footer — it anchors the warm palette and keeps it from feeling too soft or decorative.
- No blue, no green, no "tech" colors. This deliberately avoids looking like a generic SaaS product.

---

## 3. Typography

- **Headline typeface:** a thin-to-light weight serif or high-contrast sans with generous letter-spacing. Large size (48–72px for hero headlines on desktop), light/regular weight — never bold. The reference's headlines read as elegant and unhurried, not punchy.
- **Body typeface:** a clean, simple sans-serif, regular weight, smaller size, generous line-height (1.6–1.8) for readability and to reinforce the spacious feel.
- **Hierarchy through size and space, not weight.** Avoid bolding text for emphasis — instead use size contrast, color (charcoal vs. warm gray), or a small accent-colored label/badge above a heading.
- **Labels and eyebrow text:** small, uppercase, letter-spaced (e.g. "EXPERT ADVICE"), set in the secondary text color — used above headlines as a quiet category marker, matching the small circular "HIRE EXPERT" badge pattern in the reference.

---

## 4. Shape Language

- **Organic blob shapes** (soft, asymmetric rounded forms — not perfect circles, not sharp rectangles) in terracotta and mustard sit behind photography and key content blocks. These are the signature visual device of this design.
- **Circular crops** for any person imagery or avatar-like elements (profile photos, testimonial avatars).
- **Pill-shaped buttons** — fully rounded ends, black fill, white text, small circular icon/arrow motif inside or beside the label (echoing the "HIRE EXPERT ⟶" pattern).
- **Soft rounded-rectangle cards** (not sharp corners, not fully rounded) for content panels like the three-column service blocks and the citation/result cards.
- Avoid straight dividing lines where a blob or a soft curve can do the same job — this reinforces the "classy, not corporate" feel.

---

## 5. Layout & Spacing

- **Generous whitespace is the dominant feature**, not an afterthought — err on the side of more margin and padding than feels necessary.
- **Asymmetric compositions**: text block on one side, large organic image/shape composition on the other, rather than centered, symmetric layouts.
- **Section rhythm**: alternate warm-cream sections with occasional full-bleed dark (charcoal) sections for contrast and pacing, similar to the dark footer block in the reference.
- **Grid**: a loose 12-column grid is fine structurally, but content should feel editorial, not grid-locked — allow shapes and images to break out of strict alignment.

---

## 6. Component Direction (shadcn components, styled to this system)

- **Buttons:** primary = black pill with white text; secondary = outlined pill in charcoal or terracotta, transparent background.
- **Badges** (for law citations): small pill shape, cream or white background, thin border, charcoal text, terracotta or mustard used only as a small dot/accent — not a full-color fill, to avoid competing with the hero blob shapes.
- **Skeletons:** keep skeleton shapes soft-rounded (matching the card radius), in a muted warm-gray tone, never a cold blue-gray — skeleton loading states should still feel like part of this palette, not a generic framework default.
- **Tooltips:** small, cream/white background, soft shadow, charcoal text, rounded corners matching the card radius — understated, not a dark high-contrast tooltip.
- **Toasts (sonner):** styled with the same cream/white surface and charcoal text; use terracotta only for a small accent icon/border on warning-type toasts, mustard for neutral/info, and reserve a muted red only if a true error state is needed (keep even errors calm, not alarming — fitting the "stressful moment" context from Section 1).
- **Cards:** white/near-white surface on the cream background, soft shadow (barely-there, diffuse, not a hard drop shadow), rounded corners (~16–24px radius), generous internal padding.

---

## 7. Imagery & Iconography

- Photography (if used) should be warm-toned, natural light, people in professional dress — matching the reference's lawyer portraits — not stock-photo cold/blue-toned imagery.
- Icons: simple, thin-line, monochrome (charcoal or white depending on background) — small circular icon badges (like the "allegations / support" icons in the reference) rather than large illustrative icon sets.
- The scales-of-justice / gavel motif from the reference can be echoed sparingly as a single hero illustration or icon — not repeated throughout the UI, to avoid feeling like generic legal clipart.

---

## 8. What to Avoid

- Pure white backgrounds, cold grays, or blue accent colors — these break the warm, premium feel immediately.
- Bold, heavy headline type — this reads as aggressive/urgent, which conflicts with the "calm advisor" principle.
- Dense, bordered tables or boxed-in grid layouts — too institutional/government-portal.
- Overusing the terracotta/mustard blobs as background fill everywhere — they're a signature accent precisely because they're used with restraint.
- Sharp, hard-edged cards or buttons — everything in this system is soft-edged or fully rounded.