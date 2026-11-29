// iPhone Home Screen app bug (iOS 26 and later, seen again on iOS 27): with the
// see-through status bar ("black-translucent" + viewport-fit=cover) iOS lays the
// page out in a box that starts at the top of the screen but is shorter than
// the screen by about the status bar's height (47 pt on notch phones, 59-62 pt
// with the Dynamic Island). iOS paints the strip below that box itself, and no
// page element can draw in it. The strip already covers the home bar, so the
// bars that add the home-bar inset (env(safe-area-inset-bottom)) count that
// space twice. Measuring the strip lets the CSS take it off their padding.
// See WebKit bug 301994 and docs/handoff.md.

/** Larger differences are not this bug (a resized window, for example). */
export const MAX_GAP = 80;

export type ScreenSizes = {
  /** navigator.standalone: true only in an iPhone/iPad Home Screen app. */
  standalone: boolean;
  innerWidth: number;
  innerHeight: number;
  screenWidth: number;
  screenHeight: number;
};

/** How far the page's box stops short of the bottom of the screen, in CSS pixels. */
export function homeScreenGap(sizes: ScreenSizes): number {
  if (!sizes.standalone) return 0;
  // iOS reports the screen in portrait whichever way the phone is held.
  const portrait = sizes.innerHeight >= sizes.innerWidth;
  const long = Math.max(sizes.screenWidth, sizes.screenHeight);
  const short = Math.min(sizes.screenWidth, sizes.screenHeight);
  // The bug's box is full width. A narrower page is a resized window (an iPad
  // in Split View or Stage Manager), and its shorter height is not this strip.
  if (Math.abs((portrait ? short : long) - sizes.innerWidth) > 1) return 0;
  const gap = Math.round((portrait ? long : short) - sizes.innerHeight);
  return gap > 0 && gap <= MAX_GAP ? gap : 0;
}

/** Keeps --fl-vp-gap on the page up to date; returns a function that stops. */
export function watchHomeScreenGap(): () => void {
  const root = document.documentElement;
  const update = () => {
    const gap = homeScreenGap({
      standalone: (navigator as Navigator & { standalone?: boolean }).standalone === true,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      screenWidth: window.screen.width,
      screenHeight: window.screen.height,
    });
    if (gap) root.style.setProperty("--fl-vp-gap", `${gap}px`);
    else root.style.removeProperty("--fl-vp-gap");
  };
  update();
  // iOS can settle the box a moment after launch or rotation.
  const settle = window.setTimeout(update, 500);
  const onVisible = () => {
    if (document.visibilityState === "visible") update();
  };
  const events = ["resize", "orientationchange", "pageshow"];
  for (const name of events) window.addEventListener(name, update);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    window.clearTimeout(settle);
    for (const name of events) window.removeEventListener(name, update);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
