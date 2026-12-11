---
version: 1.0
name: CheeseOps Plinth
source: Adapted from Foldline Plinth (https://foldline.co/id/design-md/plinth) for Jakarta Cheese Factory ERP & WMS
dial: ENERGY 2 / RHYTHM 2 / MOTION 1
colors:
  primary: "#1E1A16"
  on-primary: "#F4EFE8"
  dark: "#1A1613"
  night-wall: "#2A211A"
  wall: "#F4EFE8"
  neutral: "#ECE5DC"
  surface: "#FFFFFF"
  hairline: "#DDD4C7"
  muted: "#5E564C"
  error: "#9C3A1F"
  accent: "#C9921A"
  accent-hover: "#B38014"
  success: "#1F6F4A"
typography:
  sans: "Inter"
  mono: "Roboto Mono"
radii:
  control: "8px"
  card: "12px"
  modal: "16px"
  badge: "9999px"
---

# CheeseOps Plinth Design System

## Design Read
Reading this as: Internal bakery ERP and warehouse management application (WMS) for Jakarta Cheese Factory production, warehouse, branch, and executive teams, in a Foldline Plinth warm stone-and-ink architectural gallery system, dial ENERGY 2 / RHYTHM 2 / MOTION 1.

## Overview
Built on the Foldline **Plinth** aesthetic (`foldline.co/id/design-md/plinth`): a quiet, heavy studio-and-maker system where real operational data stands on a crisp paper plinth against a warm plaster stone wall (`#F4EFE8`). Heavy espresso ink (`#1E1A16`), tactile neutral stone (`#ECE5DC`), 1px architectural hairlines (`#DDD4C7`), and matte surfaces eliminate AI-slop noise (no blurred radial orbs, no glassmorphism stacking, no rainbow gradients, no sparkle icons).

## Color Architecture (2 Core Neutrals + 1 Brand Accent)
- **Ink (`#1E1A16`)**: Primary text, primary headings, high-contrast ledger headers, and dark focal containers.
- **Dark Rail (`#1A1613`) & Night Wall (`#2A211A`)**: Navigation sidebar rail and executive alert/summary bands.
- **Warm Stone Wall (`#F4EFE8`)**: Application ground plane.
- **Stone Neutral (`#ECE5DC`)**: Table headers, toolbar strips, and inactive segmented controls.
- **Gallery Paper (`#FFFFFF`)**: Primary data cards, forms, and tables separated strictly by `1px solid #DDD4C7` hairlines.
- **Muted Ink (`#5E564C`)**: Secondary metadata and column labels (WCAG AA > 5.8:1 contrast on `#FFFFFF` and `#F4EFE8`).
- **Editorial Terracotta (`#9C3A1F`)**: Reject QC, shrinkage/loss, out-of-stock, and destructive alerts.
- **One Deliberate Accent (`#C9921A`)**: Jakarta Cheese Factory gold reserved strictly for the primary action CTA, active navigation marker, and active focus ring. Never spread across every border or badge.

## Typography
- **Display & UI (`Inter`)**: Crisp screen-engineered sans-serif (`400–800`, OpenType `cv02`/`cv03`/`cv04`/`cv11`) for effortless readability across dense Indonesian ERP tables, forms, and navigation.
- **Ledger & Spec Mono (`Roboto Mono`)**: Clean neutral monospace strictly for tabular quantities, SKU codes, PO/SJ/Batch numbers, timestamps, and Rupiah values (`font-variant-numeric: tabular-nums`, `-0.015em` tracking).

## Elevation, Radius & Motion
- **Flat Ground Plane**: Page cards, KPI tiles, and tables sit flat on `#F4EFE8` with `1px solid #DDD4C7` hairlines (`shadow: none`). Shadows are reserved strictly for floating overlays (Modals and Portal Dropdowns).
- **Glassmorphism Cap**: Matte solid surfaces across header, sidebar, cards, and footer. Subtle backdrop dimming is allowed only on modal overlays (1 element max).
- **Deliberate Radii**: `8px` (`rounded-lg`) for inputs, buttons, and dropdown triggers; `12px` (`rounded-xl`) for cards and panels; `16px` (`rounded-2xl`) for modals; `9999px` strictly for status badges and user avatars.
- **Motion (`MOTION 1`)**: Hover and focus transitions only (`150ms ease`). No endless pulses, no floating loops, no stacked entrance bounces. Always honors `prefers-reduced-motion: reduce`.

## Anti-Slop Standards (`miqdadbadjuber/anti-slop`)
- Zero decorative `Sparkles` icons or emoji scattered in UI copy (emoji allowed only inside WhatsApp Chat reactions).
- Zero capsule eyebrow badges duplicating H1 headlines.
- Zero em-dashes (`—`) in user-facing copy.
- Zero hardcoded dropdown arrays or fake placeholder names in frontend components; all selectable options come from backend `/api/settings` or live database endpoints.
