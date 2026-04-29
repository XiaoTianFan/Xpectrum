---
name: Atelier Morandi
colors:
  surface: '#fbf8ff'
  surface-dim: '#dad9e3'
  surface-bright: '#fbf8ff'
  surface-container-lowest: '#ffffff'
  surface-container-low: '#f4f2fd'
  surface-container: '#eeedf7'
  surface-container-high: '#e8e7f1'
  surface-container-highest: '#e3e1ec'
  on-surface: '#1a1b22'
  on-surface-variant: '#444653'
  inverse-surface: '#2f3038'
  inverse-on-surface: '#f1f0fa'
  outline: '#757685'
  outline-variant: '#c4c5d6'
  surface-tint: '#3654c8'
  primary: '#001e73'
  on-primary: '#ffffff'
  primary-container: '#002fa7'
  on-primary-container: '#90a4ff'
  inverse-primary: '#b8c4ff'
  secondary: '#526165'
  on-secondary: '#ffffff'
  secondary-container: '#d2e3e7'
  on-secondary-container: '#566569'
  tertiary: '#292823'
  on-tertiary: '#ffffff'
  tertiary-container: '#3f3e39'
  on-tertiary-container: '#aba9a2'
  error: '#ba1a1a'
  on-error: '#ffffff'
  error-container: '#ffdad6'
  on-error-container: '#93000a'
  primary-fixed: '#dde1ff'
  primary-fixed-dim: '#b8c4ff'
  on-primary-fixed: '#001355'
  on-primary-fixed-variant: '#1439af'
  secondary-fixed: '#d5e5ea'
  secondary-fixed-dim: '#b9c9ce'
  on-secondary-fixed: '#0f1e21'
  on-secondary-fixed-variant: '#3a494d'
  tertiary-fixed: '#e5e2da'
  tertiary-fixed-dim: '#c9c6bf'
  on-tertiary-fixed: '#1c1c17'
  on-tertiary-fixed-variant: '#484741'
  background: '#fbf8ff'
  on-background: '#1a1b22'
  surface-variant: '#e3e1ec'
typography:
  display-xl:
    fontFamily: Epilogue
    fontSize: 64px
    fontWeight: '300'
    lineHeight: '1.1'
    letterSpacing: -0.02em
  headline-lg:
    fontFamily: Epilogue
    fontSize: 40px
    fontWeight: '400'
    lineHeight: '1.2'
    letterSpacing: -0.01em
  headline-md:
    fontFamily: Epilogue
    fontSize: 28px
    fontWeight: '500'
    lineHeight: '1.3'
  body-lg:
    fontFamily: Manrope
    fontSize: 18px
    fontWeight: '400'
    lineHeight: '1.6'
  body-md:
    fontFamily: Manrope
    fontSize: 16px
    fontWeight: '400'
    lineHeight: '1.6'
  label-caps:
    fontFamily: Manrope
    fontSize: 12px
    fontWeight: '600'
    lineHeight: '1.0'
    letterSpacing: 0.08em
rounded:
  sm: 0.125rem
  DEFAULT: 0.25rem
  md: 0.375rem
  lg: 0.5rem
  xl: 0.75rem
  full: 9999px
spacing:
  unit: 4px
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  xl: 40px
  xxl: 80px
  gutter: 24px
  margin-page: 64px
---

## Brand & Style

This design system is inspired by the still-life philosophy of Giorgio Morandi, focusing on the tonal relationship between objects and their surrounding space. The aesthetic leans into a **Minimalist-Editorial** style, where the interface feels more like a curated gallery or a high-end publication than a traditional digital tool.

The brand personality is intellectual, serene, and intentionally understated. It targets professional creatives, architectural firms, and premium editorial platforms that value "the space between" as much as the content itself. By utilizing a mid-to-low contrast foundation, we create a calm environment that reduces cognitive load, allowing the vibrant Yves Klein blue to act as a singular, powerful signal for action and intent.

## Colors

The palette is rooted in "non-colors"—desaturated earth tones that provide a soft, matte texture to the interface.

- **The Canvas (#F2F0EB):** Instead of pure white, the background uses a warm, tactile beige to reduce eye strain and feel more like heavy-weight paper.
- **The Accent (#002FA7):** Yves Klein blue is the sole high-chroma element. It must be used sparingly for primary calls to action, active states, and critical indicators.
- **The Muted Tones:** Dusty blues and desaturated beiges (#e5e2da) are used for secondary UI elements, grouping, and non-critical status indicators.
- **The Ink (#3C3C3B):** Typography is never pure black, but a deep, warm grey to maintain the soft-focus Morandi aesthetic.

## Typography

The typography follows an editorial hierarchy. **Epilogue** provides a geometric yet soulful structure for headlines, evoking the precision of modern art catalogs. **Manrope** is used for body text and functional labels to ensure professional clarity and a balanced, calm reading experience.

Key styling rules:
- **Tight Headlines:** Large display type should have tighter tracking and line height to appear as a singular "object."
- **Generous Body:** Body copy requires ample line height (1.6) to respect the "breathable" nature of the design system.
- **Micro-labels:** Use all-caps with generous letter spacing for categories and small labels to provide a rhythmic contrast to the fluid body text.

## Elevation & Depth

This design system avoids heavy shadows and traditional 3D depth. Instead, it uses **Tonal Layering** and **Ghost Outlines**.

- **Stacked Tones:** Depth is created by placing a slightly darker tone (e.g., Muted Beige) on top of a lighter tone (Canvas). 
- **Soft Diffusion:** If a shadow is absolutely necessary for a floating modal, use a very large blur (32px+) with extremely low opacity (4-6%) tinted with the Dusty Blue color, rather than pure grey.
- **Flat Planes:** Treat the UI as a series of matte paper sheets overlapping. There are no "beveled" edges or glossy surfaces.

## Shapes

The shape language is "Soft-Modernist." The individual components have a subtle `0.25rem` radius to prevent the interface from feeling sharp or aggressive.

- **Primary Radius:** Used for buttons, input fields, and small cards.
- **Large Radius:** For major container sections, use `0.5rem` to maintain a gentle, organic feel.
- **Full Rounding:** Only used for tags/chips and notification badges to distinguish them from structural elements.

## Components

- **Buttons:**
    - *Primary:* Solid Yves Klein blue with white text. No shadow.
    - *Secondary:* Outlined with a 1px border of Muted Clay. Text in Ink.
    - *Tertiary:* Ghost style, using the Label-Caps typography.
- **Cards:**
    - Cards should not have borders. Use a subtle tonal shift (Canvas to Muted Beige) to define the container boundaries.
- **Input Fields:**
    - Use "Underline" style or a very light Muted Clay background. Focus state is indicated by the Yves Klein blue becoming the border color or the cursor color.
- **Chips/Tags:**
    - Use the Dusty Blue or Muted Beige as a background with Ink text. These should be pill-shaped to contrast against the mostly rectangular UI.
- **Progress Indicators:**
    - Always use Yves Klein blue for the "active" portion of the progress bar, set against a background of the Canvas color.
- **Lists:**
    - Separated by thin 1px lines in Muted Clay with a high amount of vertical padding (16px - 24px) between items to maintain the editorial rhythm.