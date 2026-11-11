/** ID-1 card (85.60 × 53.98 mm): national IDs, driver's licences, UMID and most government cards. */
export const ID_CARD_RATIO = 85.6 / 53.98;

export type Rect = { x: number; y: number; width: number; height: number };
export type Size = { width: number; height: number };

/** The on-screen frame: as wide as fits, card-shaped, a little above centre. */
export function idCardFrame(view: Size): Rect {
  const width = Math.min(view.width * 0.88, view.height * 0.62 * ID_CARD_RATIO);
  const height = width / ID_CARD_RATIO;
  return { x: (view.width - width) / 2, y: (view.height - height) * 0.42, width, height };
}

/**
 * Maps the on-screen frame back to video pixels. The video is shown with object-fit: cover,
 * so it is scaled up and centred; the crop undoes exactly that.
 */
export function frameToVideoRect(frame: Rect, view: Size, video: Size): Rect {
  const scale = Math.max(view.width / video.width, view.height / video.height);
  const offsetX = (view.width - video.width * scale) / 2;
  const offsetY = (view.height - video.height * scale) / 2;
  return {
    x: (frame.x - offsetX) / scale,
    y: (frame.y - offsetY) / scale,
    width: frame.width / scale,
    height: frame.height / scale,
  };
}
