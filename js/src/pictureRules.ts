// WHY: the launcher is our control, not the page's, and it is the one element mid-interaction at the instant of the shot.
export const LAUNCHER_ATTRIBUTE = "data-bugreport-launcher";

export function imageAllowed(img: HTMLImageElement, origins: string[]): boolean {
  const src = img.currentSrc || img.src;
  if (!src || src.startsWith("data:") || src.startsWith("blob:")) {
    return true;
  }

  try {
    return origins.includes(new URL(src, window.location.href).origin);
  } catch {
    return false;
  }
}
