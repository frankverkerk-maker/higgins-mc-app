export const MIN_TOUCH_SIZE = 44;

/** Shared layout policy; no features or permissions are removed on a phone. */
export function mobileLayout(width: number, fontScale = 1) {
  const compact = width < 480;
  const narrow = width < 360 || fontScale >= 1.3;
  return {
    compact,
    narrow,
    stackedAgentDetails: compact || fontScale >= 1.3,
    horizontalPadding: compact ? 12 : 20,
    quickCommandColumns: compact ? 2 : 3,
    tabFontSize: narrow ? 9 : 10,
    tabLabelLetterSpacing: compact ? 0 : 0.3,
    touchSize: MIN_TOUCH_SIZE,
  } as const;
}
