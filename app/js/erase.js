// What was erased on a page: marks kept on the app's page objects (page.erased), each one
//   { x, y, w, h }                a box, or
//   { r, points: [x, y, x, y…] }  a circle of radius r, dragged along those points,
// in points of the page as displayed before the editor turns it, from its top-left
// corner. They are painted white over the page wherever it's drawn, but under its form
// fields, which aren't erased. In the PDFs made from it, what they cover isn't there at
// all (see flatten.js).

import { imageLayout } from './geometry.js';

/** Paint marks on a canvas whose units are the page's points. */
export function paintMarks(ctx, marks) {
  ctx.fillStyle = ctx.strokeStyle = '#fff';
  ctx.lineCap = ctx.lineJoin = 'round';
  for (const mark of marks) {
    if (!mark.points) {
      ctx.fillRect(mark.x, mark.y, mark.w, mark.h);
      continue;
    }
    const { points, r } = mark;
    ctx.beginPath();
    if (points.length === 2) {
      ctx.arc(points[0], points[1], r, 0, 2 * Math.PI);
      ctx.fill();
      continue;
    }
    ctx.moveTo(points[0], points[1]);
    for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
    ctx.lineWidth = 2 * r;
    ctx.stroke();
  }
}

/**
 * Paint marks on a canvas the page was drawn on at scale (pixels per point), turned by
 * rotation, but not on the boxes to spare.
 */
export function paintErased(canvas, page, marks, scale, rotation, spare = []) {
  const ctx = canvas.getContext('2d');
  const [w, h] = rotation % 180 === 0 ? [page.w, page.h] : [page.h, page.w];
  ctx.save();
  ctx.setTransform(scale, 0, 0, scale, (w * scale) / 2, (h * scale) / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.translate(-page.w / 2, -page.h / 2);
  for (const box of spare) {
    if (!touches(marks, box)) continue;
    ctx.beginPath();
    ctx.rect(-page.w, -page.h, 3 * page.w, 3 * page.h);
    ctx.rect(box.x, box.y, box.w, box.h);
    ctx.clip('evenodd');
  }
  paintMarks(ctx, marks);
  ctx.restore();
}

/** A point of the page as displayed, turned by the editor too, as one of the page before that. */
export function unturned(page, x, y) {
  switch (page.rotation) {
    case 90: return [y, page.h - x];
    case 180: return [page.w - x, page.h - y];
    case 270: return [page.w - y, x];
    default: return [x, y];
  }
}

/** Whether something in a rectangle of the page, or closer to it than margin, was erased, if only in part. */
export function touches(marks, { x, y, w, h }, margin = 0) {
  return Boolean(marks?.some((mark) => {
    if (!mark.points) return mark.x < x + w + margin && mark.x + mark.w > x - margin && mark.y < y + h + margin && mark.y + mark.h > y - margin;
    const { points, r } = mark;
    const box = [x, y, x + w, y + h];
    for (let i = 0; i < points.length; i += 2) {
      const next = i + 2 < points.length ? i + 2 : i;
      if (distance(box, points[i], points[i + 1], points[next], points[next + 1]) < r + margin) return true;
    }
    return false;
  }));
}

/** How far a line is from a box [left, top, right, bottom]: 0 where they meet. */
function distance([left, top, right, bottom], x1, y1, x2, y2) {
  // The part of the line within the box's sides, if any (Liang and Barsky's way of clipping).
  let from = 0;
  let to = 1;
  for (const [d, low, high] of [[x2 - x1, left - x1, right - x1], [y2 - y1, top - y1, bottom - y1]]) {
    if (d) {
      from = Math.max(from, Math.min(low / d, high / d));
      to = Math.min(to, Math.max(low / d, high / d));
    } else if (low > 0 || high < 0) to = -1;
  }
  if (from <= to) return 0;
  // Otherwise the closest points are an end of the line, or a corner of the box.
  const toBox = (x, y) => Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom));
  const length = (x2 - x1) ** 2 + (y2 - y1) ** 2;
  const toLine = (x, y) => {
    const t = length ? Math.min(1, Math.max(0, ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / length)) : 0;
    return Math.hypot(x - x1 - t * (x2 - x1), y - y1 - t * (y2 - y1));
  };
  return Math.min(toBox(x1, y1), toBox(x2, y2), toLine(left, top), toLine(right, top), toLine(left, bottom), toLine(right, bottom));
}

/** An image page's marks, moved along with the image when it's placed on its page in another way. */
export function movedMarks(marks, source, before, after) {
  const a = imageLayout(source.width, source.height, before);
  const b = imageLayout(source.width, source.height, after);
  const k = b.w / a.w;
  // Images are in the middle of their pages, so y is the same from the top and from the bottom.
  const [mx, my] = [(x) => (x - a.x) * k + b.x, (y) => (y - a.y) * k + b.y];
  return marks.map((mark) =>
    mark.points
      ? { r: mark.r * k, points: mark.points.map((v, i) => (i % 2 ? my(v) : mx(v))) }
      : { x: mx(mark.x), y: my(mark.y), w: mark.w * k, h: mark.h * k });
}

const keys = new WeakMap();
let lastKey = 0;

/** A short name for what was erased on a page, for telling apart pages that look different. */
export function erasedKey(marks) {
  if (!keys.has(marks)) keys.set(marks, ++lastKey);
  return keys.get(marks);
}
