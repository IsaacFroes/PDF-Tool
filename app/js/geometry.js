// Page geometry in PDF points (1/72 inch).

export const PAGE_SIZES = {
  a4: [595.28, 841.89],
  a5: [419.53, 595.28],
  letter: [612, 792],
  legal: [612, 1008],
};

export const MARGINS = { none: 0, small: 18, medium: 36, large: 72 };

// "Same as image" pages treat image pixels as 96 DPI.
const PX_TO_PT = 72 / 96;

export const DEFAULT_IMAGE_LAYOUT = { size: 'a4', orientation: 'auto', margin: 'none' };

export const layoutKey = (l) => `${l.size}/${l.orientation}/${l.margin}`;

/**
 * Where an image of imgW x imgH pixels goes on its page: the page size (pw, ph)
 * and the image box (x, y, w, h), measured from the bottom-left corner.
 */
export function imageLayout(imgW, imgH, layout) {
  const m = MARGINS[layout.margin] ?? 0;
  let pw, ph;
  if (layout.size === 'fit') {
    pw = imgW * PX_TO_PT + 2 * m;
    ph = imgH * PX_TO_PT + 2 * m;
  } else {
    [pw, ph] = PAGE_SIZES[layout.size] ?? PAGE_SIZES.a4;
    const landscape = layout.orientation === 'landscape' || (layout.orientation === 'auto' && imgW > imgH);
    if (landscape) [pw, ph] = [ph, pw];
  }
  const scale = Math.min((pw - 2 * m) / imgW, (ph - 2 * m) / imgH);
  const w = imgW * scale;
  const h = imgH * scale;
  return { pw, ph, x: (pw - w) / 2, y: (ph - h) / 2, w, h };
}

/** Size of a page as it will appear, including its rotation. */
export function visualSize(page) {
  return page.rotation % 180 === 0 ? [page.w, page.h] : [page.h, page.w];
}
