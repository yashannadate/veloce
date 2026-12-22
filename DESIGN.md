---
version: alpha
name: Privy
description: A bright, minimalist fintech system with a sharp editorial voice and a subtle violet accent.
colors:
  primary: "#000000"
  secondary: "#7C7C84"
  tertiary: "#0000EE"
  neutral: "#FFFFFF"
  surface: "#F7F7FA"
  on-surface: "#060615"
  error: "#D92D20"
  border: "#C9C9CC"
  muted: "#E9E9EE"
  overlay: "#F3F0FF"
typography:
  headline-display:
    fontFamily: "FFF Acid Grotesk Normal"
    fontSize: "58px"
    fontWeight: 400
    lineHeight: "64px"
    letterSpacing: "-0.03em"
  headline-lg:
    fontFamily: "FFF Acid Grotesk Normal"
    fontSize: "44px"
    fontWeight: 400
    lineHeight: "48px"
    letterSpacing: "-0.03em"
  headline-md:
    fontFamily: "FFF Acid Grotesk Normal"
    fontSize: "34px"
    fontWeight: 400
    lineHeight: "41px"
    letterSpacing: "-0.02em"
  headline-sm:
    fontFamily: "FFF Acid Grotesk Normal"
    fontSize: "26px"
    fontWeight: 400
    lineHeight: "31px"
    letterSpacing: "-0.02em"
  body-xl:
    fontFamily: "Inter"
    fontSize: "20px"
    fontWeight: 400
    lineHeight: "30px"
    letterSpacing: "0em"
  body-lg:
    fontFamily: "Inter"
    fontSize: "18px"
    fontWeight: 400
    lineHeight: "28px"
    letterSpacing: "0em"
  body-md:
    fontFamily: "Inter"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: "24px"
    letterSpacing: "0em"
  body-sm:
    fontFamily: "Inter"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "20px"
    letterSpacing: "0em"
  label-lg:
    fontFamily: "sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: "24px"
    letterSpacing: "0em"
  label-md:
    fontFamily: "sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: "20px"
    letterSpacing: "0em"
  label-sm:
    fontFamily: "sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "16px"
    letterSpacing: "0.04em"
  caption-md:
    fontFamily: "Inter"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: "16px"
    letterSpacing: "0em"
rounded:
  none: 0px
  sm: 4px
  md: 8px
  lg: 16px
  xl: 24px
  full: 9999px
spacing:
  xs: 12px
  sm: 20px
  md: 32px
  lg: 60px
  xl: 80px
  gutter: 24px
  section: 96px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.neutral}"
    typography: "{typography.label-md}"
    rounded: "{rounded.full}"
    padding: "10px 18px"
  button-primary-hover:
    backgroundColor: "{colors.on-surface}"
    textColor: "{colors.neutral}"
    rounded: "{rounded.full}"
  button-secondary:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.primary}"
    typography: "{typography.label-md}"
    rounded: "{rounded.full}"
    padding: "10px 18px"
  button-secondary-hover:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.primary}"
    rounded: "{rounded.full}"
  button-tertiary:
    backgroundColor: "transparent"
    textColor: "{colors.primary}"
    typography: "{typography.label-md}"
    rounded: "{rounded.full}"
    padding: "8px 0px"
  card:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.on-surface}"
    rounded: "{rounded.lg}"
    padding: "16px"
  input:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.on-surface}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: "12px 14px"
  chip:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.on-surface}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
    padding: "6px 10px"
---

# Privy

## Overview
Privy feels polished, modern, and highly trustworthy, with a light editorial tone rather than a playful consumer app vibe. The layout is spacious and airy, using strong contrast and a restrained palette to keep the focus on product credibility and financial clarity. It targets builders and fintech teams that want a premium platform presentation without visual clutter.

## Colors
- **Primary (#000000):** The main ink color for logos, headlines, nav text, and the filled CTA button. It gives the page a crisp, authoritative fintech feel.
- **Secondary (#7C7C84):** A soft gray used for supporting copy, muted labels, and less important UI text. It helps hierarchy stay calm and readable.
- **Tertiary (#0000EE):** A vivid hyperlink blue used as the brand accent and for subtle interactive emphasis. It reads as digital, direct, and slightly technical.
- **Neutral (#FFFFFF):** The dominant base surface for the page, cards, and white UI shells. It keeps the interface bright and minimal.
- **Surface (#F7F7FA):** A faint cool off-white for secondary panels and hover-like neutral areas. It adds depth without introducing heavy shadows.
- **On-surface (#060615):** A near-black ink tone that works well for body copy and product screenshots where pure black would feel too harsh.
- **Border (#C9C9CC):** A light gray border color for hairline dividers, outlined buttons, and UI framing. It supports the minimalist structure.
- **Muted (#E9E9EE):** A very light neutral for low-contrast UI fills, separators, and background accents. Useful for subtle component states.
- **Overlay (#F3F0FF):** A pale lavender tint that echoes the gradient hero treatment and the product imagery. It should stay soft and atmospheric.
- **Error (#D92D20):** Reserved for validation states and destructive feedback only. It should remain rare and highly visible.

## Typography
The system combines an expressive display face, FFF Acid Grotesk Normal, with Inter for readable long-form content and a generic sans-serif fallback for utility labels. Headlines are light in weight at 400 and rely on tight negative letter spacing for a sleek, contemporary editorial look. Body text stays neutral and highly legible, while labels are quiet and functional rather than heavily styled.

Use `headline-display`, `headline-lg`, and `headline-md` for hero statements and section headers. `body-xl`, `body-lg`, `body-md`, and `body-sm` support paragraphs, captions, and product-detail text with comfortable line heights. `label-lg`, `label-md`, and `label-sm` are appropriate for buttons, nav items, and UI microcopy; `label-sm` can carry a subtle uppercase-like rhythm through increased letter spacing in small contexts, but the visual system does not depend on shouting or heavy caps.

## Layout
The page uses a wide, fluid marketing layout with a strong central hero split between copy on the left and product imagery on the right. Content breathes generously, with large section gaps and a clean visual runway rather than a dense grid. The spacing scale is intentionally simple: compact elements use 12px and 20px rhythms, standard content sits around 32px, and major section separation expands to 60px and 80px.

Primary containers should feel expansive and centered, with generous horizontal padding and minimal boxed framing. Cards and product panels use modest internal padding around 16px to 24px, while larger sections should keep whitespace intact instead of stacking too many elements. The system favors large editorial margins over dense modular spacing.

## Elevation & Depth
Depth is created mostly through contrast, layering, and soft tonal separation rather than dramatic shadow. The UI is largely flat, with white cards and light borders doing most of the work. The hero artwork adds atmosphere through a violet gradient field and subtle grain, which gives the page a premium, slightly luminous finish without looking glossy or heavy.

Use borders and tonal backgrounds for separation before reaching for shadow. If shadows are used at all, keep them extremely soft and restrained so they do not fight the minimal brand language. Product screenshots may sit inside rounded shells, but the overall system should remain crisp and airy.

## Shapes
The shape language is rounded but disciplined. Interactive controls use `rounded.full` pill geometry, while cards and embedded surfaces use modest `rounded.md` to `rounded.lg` corners. The result is friendly and modern, but still precise enough for a financial product.

Avoid overly squircle or cartoon-like rounding. Large containers can be gently softened, but the system should never feel bubbly or informal.

## Components
Buttons are the most distinct interactive pattern in the system. `button-primary` is a filled black pill with white text, used for the main conversion action like “Get started.” `button-secondary` is an outlined pill with white fill and black border, used for supporting actions like “Contact sales.” `button-tertiary` is reserved for lightweight text-only actions in dense navigation or utility areas. Hover states should stay subtle: slightly deeper fills, no dramatic elevation, and no color shifts that break the monochrome discipline.

Cards should be white, lightly bordered, and softly rounded via `card`. They are structural rather than decorative, so avoid heavy shadows and keep padding comfortable but not oversized. Inputs should mirror the same clean card logic: white background, clear text color, `rounded.md`, and moderate internal padding for fast scanning and confident data entry.

Chips and small tags should use `chip` with a quiet surface fill and pill rounding. They should feel informational, not promotional. For navigation, keep top-level items text-based and minimally styled, with dropdown indicators and generous horizontal spacing so the header stays calm and legible.

Product imagery is part of the system language, so mock dashboards and mobile frames should retain their own clean white shells and rounded corners. Let the purple-accent artwork provide energy; the components themselves should remain utilitarian and uncluttered.

## Do's and Don'ts
- Do keep the UI bright, spacious, and confidence-building.
- Do use black, white, and cool gray as the core palette, with blue as a restrained accent.
- Do favor pill-shaped primary actions and lightly rounded cards.
- Do use the display face for large marketing headlines and Inter for body copy.
- Don't introduce heavy shadows, glassmorphism, or complex gradients in standard UI.
- Don't overuse the blue accent; it should support hierarchy, not dominate it.
- Don't make buttons or cards overly tall, chunky, or playful.
- Don't compress sections too tightly; the brand depends on breathing room.
