import type { ViewStyle, TextStyle } from 'react-native';

import { UI_FONT } from '@/platform/ui-font';

import { CODE_FONT } from './code-font';

/**
 * Semantic design tokens for OctopBot.
 *
 * Colors, layout and component anatomy come from the Ardot design file
 * (https://ardot.tencent.com/file/745886345003849) — the design uses
 * black-alpha overlays on #FAFAFA, which map to white-alpha overlays in
 * dark mode. Accent colors are palette-driven (see palettes.ts), never
 * hardcoded in components.
 *
 * Metrics follow Apple's Human Interface Guidelines where the two differ:
 * the type ramp is the iOS text-style ramp, touch targets are 44pt, and
 * rounded shapes use continuous corners (see AGENTS.md, "Design source of
 * truth").
 */

export interface ThemeTokens {
  bg: string;
  /** iOS systemGroupedBackground for inset-grouped list screens. */
  groupedBg: string;
  surface: string;
  /** A surface that sits on a tinted fill (segmented-control thumb). */
  surfaceRaised: string;
  scrim: string;
  /** Subtle fill: user bubble, active row, code chip (design: black 4%). */
  overlaySubtle: string;
  /** Pressed-row highlight, one step stronger than `overlaySubtle`. */
  overlayPressed: string;
  /** Hairline borders (design: black 6–8%). */
  borderSubtle: string;
  borderStrong: string;
  /**
   * Hairline between list rows. The 6% border is a container edge — at 1px
   * it is not perceivable as a row divider, so rows use the iOS separator
   * value instead (light `separator`, dark `opaque separator`).
   */
  separator: string;
  /** Control fill: search fields, segmented tracks (iOS system fill). */
  fill: string;
  textPrimary: string;
  textBody: string;
  textSecondary: string;
  textTertiary: string;
  textPlaceholder: string;
  textInverse: string;
  accent: string;
  accentSoft: string;
  danger: string;
  dangerSoft: string;
  /** The product mark's red (launch screen); independent of the accent palette. */
  brand: string;
  /** Warm light spilling over the launch screen's top edge. */
  splashGlow: string;
  /** The hot centre of that light, where it meets the edge. */
  splashGlowCore: string;
  /** Positive status (an expert that is running). */
  success: string;
  /** Soft fill behind a positive status, the same role as `dangerSoft`. */
  successSoft: string;
  /** Native switch-on green (iOS systemGreen), independent of accent. */
  switchOn: string;
  switchThumb: string;
  /** Native control tint (iOS systemBlue), independent of text accent. */
  controlTint: string;
  onControl: string;
  /** Ambient shadow under the composer (design: black 5%, radius 32). */
  shadow: string;
  /** Lift under pills and chips (design: black 3%, y 4, radius 20). */
  shadowSoft: string;
  /**
   * File-card glyph: a sheet of paper whose bottom band names the type.
   * Band colors follow the type's own convention (PDF red, Word blue, …);
   * the label on the band is `fileBandInk`. The glyph is decoration — the
   * type is also spelled out in the card's text.
   */
  filePaper: string;
  fileFold: string;
  fileBandInk: string;
  fileBandPdf: string;
  fileBandWord: string;
  fileBandSheet: string;
  fileBandSlides: string;
  fileBandArchive: string;
  fileBandOther: string;
  /** Full-screen photo viewer: black in both modes, as in Photos. */
  mediaBackdrop: string;
  /** Glyphs over a photo, and the dimmed disc behind them. */
  mediaControl: string;
  mediaControlFill: string;
  /** Voice call: the hang-up disc (system red in both modes) and its glyph. */
  callHangUp: string;
  callHangUpGlyph: string;
  /** Voice call banners: reconnecting (yellow), an alert (orange), and the ink on both. */
  callWarning: string;
  callAlert: string;
  callBannerInk: string;
}

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
} as const;

export const layout = {
  /** HIG minimum touch target; smaller glyphs reach it through hitSlop. */
  hitTarget: 44,
  /** Leading/trailing screen margin on compact widths. */
  screenMargin: 16,
  /** List rows are at least one touch target tall. */
  rowMinHeight: 44,
  /** Space between the keyboard's top edge and the content riding on it. */
  keyboardGap: 8,
} as const;

export const radius = {
  chip: 4,
  pill: 8,
  /** Search fields and inline controls (iOS 10pt). */
  field: 10,
  input: 12,
  card: 10,
  /** Action cards in a sheet (iOS 14pt). */
  actionCard: 14,
  bubble: 18,
  bubbleTail: 4,
  sheet: 20,
} as const;

/**
 * iOS draws rounded rectangles with continuous (superellipse) corners;
 * spread this next to any `borderRadius`. Ignored on Android.
 */
export const continuousCorners = { borderCurve: 'continuous' } as const;

/**
 * The iOS text-style ramp (size/leading at the default Dynamic Type size),
 * set in the product face. Components vary fontWeight on top of these and the
 * family follows; only code leaves it for `CODE_FONT`.
 * `reading` is `body` with looser leading for multi-line CJK message text.
 * `codeBody` is fence text: near-body monospace with roomy leading.
 */
export { UI_FONT };

export type TypeStyleName =
  | 'largeTitle'
  | 'title1'
  | 'title2'
  | 'title3'
  | 'headline'
  | 'body'
  | 'reading'
  | 'callout'
  | 'subheadline'
  | 'footnote'
  | 'caption1'
  | 'caption2'
  | 'codeBody';

export type TypeScale = Record<TypeStyleName, TextStyle & { fontSize: number; lineHeight: number }>;

export const typeScale: TypeScale = {
  largeTitle: { fontFamily: UI_FONT, fontSize: 34, lineHeight: 41, fontWeight: '700' },
  title1: { fontFamily: UI_FONT, fontSize: 28, lineHeight: 34, fontWeight: '700' },
  title2: { fontFamily: UI_FONT, fontSize: 22, lineHeight: 28, fontWeight: '700' },
  title3: { fontFamily: UI_FONT, fontSize: 20, lineHeight: 25, fontWeight: '600' },
  headline: { fontFamily: UI_FONT, fontSize: 17, lineHeight: 22, fontWeight: '600' },
  body: { fontFamily: UI_FONT, fontSize: 17, lineHeight: 22, fontWeight: '400' },
  reading: { fontFamily: UI_FONT, fontSize: 17, lineHeight: 25, fontWeight: '400' },
  callout: { fontFamily: UI_FONT, fontSize: 16, lineHeight: 21, fontWeight: '400' },
  subheadline: { fontFamily: UI_FONT, fontSize: 15, lineHeight: 20, fontWeight: '400' },
  footnote: { fontFamily: UI_FONT, fontSize: 13, lineHeight: 18, fontWeight: '400' },
  caption1: { fontFamily: UI_FONT, fontSize: 12, lineHeight: 16, fontWeight: '400' },
  caption2: { fontFamily: UI_FONT, fontSize: 11, lineHeight: 13, fontWeight: '400' },
  codeBody: { fontFamily: CODE_FONT, fontSize: 14, lineHeight: 21, fontWeight: '400' },
};

/**
 * A type style grown by `factor` — the reader's chat text size. Size and
 * leading scale together and round to whole points; the OS font scale still
 * applies on top when the text renders.
 */
export function scaleType<T extends TextStyle>(style: T, factor: number): T {
  if (factor === 1) {
    return style;
  }
  return {
    ...style,
    fontSize: style.fontSize === undefined ? undefined : Math.round(style.fontSize * factor),
    lineHeight: style.lineHeight === undefined ? undefined : Math.round(style.lineHeight * factor),
  };
}

/**
 * Motion constants shared by every animated component, so press feedback
 * and sheets feel like one system.
 */
export const motion = {
  /** Press feedback duration (ms) — near-imperceptible by design. */
  press: 120,
  /** Small state changes: toggles, chips, segmented thumb (ms). */
  state: 200,
  /** Sheets and the drawer (ms). */
  sheet: 300,
} as const;

/**
 * Opacity of a control that cannot be used right now: clearly receded, but
 * still legible so the user can tell what would become available.
 */
export const disabledOpacity = 0.4;

export type ThemeMode = 'light' | 'dark';

export const lightTokens: ThemeTokens = {
  bg: '#FFFFFF',
  groupedBg: '#F2F2F7',
  surface: '#FFFFFF',
  surfaceRaised: '#FFFFFF',
  scrim: 'rgba(0,0,0,0.40)',
  overlaySubtle: 'rgba(0,0,0,0.04)',
  overlayPressed: 'rgba(0,0,0,0.08)',
  borderSubtle: 'rgba(0,0,0,0.06)',
  borderStrong: 'rgba(0,0,0,0.08)',
  separator: 'rgba(60,60,67,0.29)',
  fill: 'rgba(118,118,128,0.12)',
  textPrimary: '#000000',
  textBody: '#000000',
  textSecondary: 'rgba(60,60,67,0.60)',
  // 55% clears 4.5:1 on both bg and surface (50% measured 3.9–4.0:1);
  // tertiary carries real 11–17pt labels, not decoration.
  textTertiary: 'rgba(0,0,0,0.55)',
  textPlaceholder: 'rgba(60,60,67,0.30)',
  textInverse: '#FFFFFF',
  accent: '#2F82D1', // overridden by the active palette
  accentSoft: 'rgba(47,130,209,0.12)',
  danger: '#D70015',
  dangerSoft: 'rgba(214,48,53,0.12)',
  brand: '#E5383B',
  splashGlow: '#FF701E',
  splashGlowCore: '#FFD3B4',
  success: '#248A3D',
  successSoft: 'rgba(36,138,61,0.12)',
  switchOn: '#34C759',
  switchThumb: '#FFFFFF',
  controlTint: '#007AFF',
  onControl: '#FFFFFF',
  shadow: 'rgba(0,0,0,0.05)',
  shadowSoft: 'rgba(0,0,0,0.03)',
  filePaper: '#FFFFFF',
  fileFold: '#DCDDE1',
  fileBandInk: '#FFFFFF',
  fileBandPdf: '#E5484D',
  fileBandWord: '#2F6FEB',
  fileBandSheet: '#1F9D55',
  fileBandSlides: '#E5661A',
  fileBandArchive: '#8E4EC6',
  fileBandOther: '#7D808C',
  mediaBackdrop: '#000000',
  mediaControl: '#FFFFFF',
  mediaControlFill: 'rgba(28,28,30,0.55)',
  callHangUp: '#FF3B30',
  callHangUpGlyph: '#FFFFFF',
  callWarning: 'rgba(255,204,0,0.92)',
  callAlert: 'rgba(255,149,0,0.92)',
  callBannerInk: '#000000',
};

export const darkTokens: ThemeTokens = {
  bg: '#000000',
  groupedBg: '#000000',
  surface: '#1C1C1E',
  surfaceRaised: '#2C2C2E',
  scrim: 'rgba(0,0,0,0.60)',
  overlaySubtle: 'rgba(255,255,255,0.06)',
  overlayPressed: 'rgba(255,255,255,0.12)',
  borderSubtle: 'rgba(255,255,255,0.10)',
  borderStrong: 'rgba(255,255,255,0.14)',
  separator: 'rgba(84,84,88,0.65)',
  fill: 'rgba(118,118,128,0.24)',
  textPrimary: '#FFFFFF',
  textBody: '#FFFFFF',
  textSecondary: 'rgba(235,235,245,0.60)',
  // 55% keeps ≥4.5:1 on the raised dark surface too (50% measured 4.2:1).
  textTertiary: 'rgba(255,255,255,0.55)',
  textPlaceholder: 'rgba(235,235,245,0.30)',
  textInverse: '#000000',
  accent: '#5B9FDC',
  accentSoft: 'rgba(91,159,220,0.16)',
  danger: '#FF6961',
  dangerSoft: 'rgba(240,106,110,0.16)',
  brand: '#FF5C57',
  splashGlow: '#FF701E',
  splashGlowCore: '#FFE2C7',
  success: '#30D158',
  successSoft: 'rgba(48,209,88,0.16)',
  switchOn: '#30D158',
  switchThumb: '#FFFFFF',
  controlTint: '#0A84FF',
  onControl: '#FFFFFF',
  shadow: 'rgba(0,0,0,0.40)',
  shadowSoft: 'rgba(0,0,0,0.30)',
  filePaper: '#E9EAEE',
  fileFold: '#BFC2CA',
  fileBandInk: '#FFFFFF',
  fileBandPdf: '#E5484D',
  fileBandWord: '#2F6FEB',
  fileBandSheet: '#1F9D55',
  fileBandSlides: '#E5661A',
  fileBandArchive: '#8E4EC6',
  fileBandOther: '#7D808C',
  mediaBackdrop: '#000000',
  mediaControl: '#FFFFFF',
  mediaControlFill: 'rgba(28,28,30,0.55)',
  callHangUp: '#FF453A',
  callHangUpGlyph: '#FFFFFF',
  callWarning: 'rgba(255,214,10,0.92)',
  callAlert: 'rgba(255,159,10,0.92)',
  callBannerInk: '#000000',
};

/** Style helpers so components never hardcode token values. */
export type ComponentStyle = ViewStyle & TextStyle;
