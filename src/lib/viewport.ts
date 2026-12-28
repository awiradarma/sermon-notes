export interface ViewportMetrics {
  width: number;
  height: number;
  offsetTop: number;
  keyboardOpen: boolean;
}

/**
 * Clamps visualViewport metrics to sane screen bounds so a fixed focus container
 * or keyboard-docked toolbar can never be pushed off-screen after iOS PWA resume.
 * - height is clamped to (0, innerHeight]
 * - offsetTop is clamped to [0, innerHeight - height] (subset of [0, innerHeight])
 */
export function clampViewportMetrics(
  innerWidth: number,
  innerHeight: number,
  vv?: { width?: number; height?: number; offsetTop?: number } | null,
): ViewportMetrics {
  const safeInnerWidth =
    Number.isFinite(innerWidth) && innerWidth > 0 ? Math.round(innerWidth) : 1024;
  const safeInnerHeight =
    Number.isFinite(innerHeight) && innerHeight > 0 ? Math.round(innerHeight) : 768;

  const rawWidth = vv?.width;
  const width =
    typeof rawWidth === 'number' && Number.isFinite(rawWidth) && rawWidth > 0
      ? Math.min(safeInnerWidth, Math.round(rawWidth))
      : safeInnerWidth;

  const rawHeight = vv?.height;
  const height =
    typeof rawHeight === 'number' && Number.isFinite(rawHeight) && rawHeight > 0
      ? Math.max(1, Math.min(safeInnerHeight, Math.round(rawHeight)))
      : safeInnerHeight;

  const rawOffsetTop = vv?.offsetTop;
  const maxSafeOffsetTop = Math.max(0, safeInnerHeight - height);
  const offsetTop =
    typeof rawOffsetTop === 'number' && Number.isFinite(rawOffsetTop)
      ? Math.max(0, Math.min(maxSafeOffsetTop, Math.round(rawOffsetTop)))
      : 0;

  const keyboardOpen = Boolean(
    vv &&
      typeof rawHeight === 'number' &&
      Number.isFinite(rawHeight) &&
      rawHeight > 0 &&
      rawHeight < safeInnerHeight * 0.85,
  );

  return { width, height, offsetTop, keyboardOpen };
}

export function isSameViewportMetrics(a: ViewportMetrics, b: ViewportMetrics): boolean {
  return (
    a.width === b.width &&
    a.height === b.height &&
    a.offsetTop === b.offsetTop &&
    a.keyboardOpen === b.keyboardOpen
  );
}

export function readClampedViewportMetrics(): ViewportMetrics {
  if (typeof window === 'undefined') {
    return { width: 1024, height: 768, offsetTop: 0, keyboardOpen: false };
  }
  return clampViewportMetrics(window.innerWidth, window.innerHeight, window.visualViewport);
}
