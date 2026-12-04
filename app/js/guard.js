// A warning before a signed PDF loses its signatures: once its pages are changed
// (or combined with other pages), the PDF saved is a new one, which can't carry
// them. Asked once per file; the change can be undone right away.

import { state, onCommit, undo } from './store.js';
import { confirmDialog } from './ui.js';
import { normAngle, plural } from './util.js';

const warned = new Set(); // ids of signed sources whose warning was answered "keep"

/** Whether pages are exactly all of the source's pages, in order and unrotated. */
function intact(pages, source) {
  return (
    pages.length === source.pageCount &&
    pages.every((p, i) => p.type === 'pdf' && p.sourceId === source.id && p.index === i && normAngle(p.rotation) === 0)
  );
}

onCommit((before, after) => {
  const signed = new Set();
  for (const page of after) {
    const source = state.sources.get(page.sourceId);
    if (source?.signatures?.count && !source.raster) signed.add(source);
  }
  for (const source of signed) {
    if (intact(after, source)) {
      warned.delete(source.id);
      continue;
    }
    if (warned.has(source.id)) continue;
    warned.add(source.id);
    const n = source.signatures.count;
    const its = n === 1 ? 'its signature' : `its ${plural(n, 'signature')}`;
    const wasHere = before.some((p) => p.sourceId === source.id);
    const message =
      (wasHere
        ? `“${source.name}” is digitally signed. With its pages changed, the PDF you save is a new one, which can’t keep ${its}: `
        : `“${source.name}” is digitally signed. Together with other pages, the PDF you save is a new one, which can’t keep ${its}: `) +
      `${n === 1 ? 'it is' : 'they are'} removed, and the document no longer shows as signed by anyone.\n\n` +
      `To keep ${n === 1 ? 'it' : 'them'}, undo this, and save or sign all the pages of “${source.name}” as they are, on their own.`;
    confirmDialog({ title: 'Editing a signed PDF', message, okText: 'Keep the change', cancelText: 'Undo it' }).then((keep) => {
      if (keep) return;
      warned.delete(source.id);
      undo();
    });
  }
});
