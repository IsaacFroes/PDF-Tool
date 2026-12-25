// A warning before a signed PDF loses its signatures: once its pages are changed
// (or combined with other pages), the PDF saved is a new one, which can't carry
// them. Asked once per file; the change can be undone right away.

import { state, onCommit, undo } from './store.js';
import { confirmDialog } from './ui.js';
import { t, tn } from './i18n.js';
import { normAngle } from './util.js';

const warned = new Set(); // ids of signed sources whose warning was answered "keep"

/** Don't warn about a file's signatures: its pages were changed before (work restored after a crash, see recovery.js). */
export function skipWarning(sourceId) {
  warned.add(sourceId);
}

/** Whether pages are exactly all of the source's pages, in order, unrotated, with nothing erased or written on them. */
function intact(pages, source) {
  return (
    pages.length === source.pageCount &&
    pages.every((p, i) => p.type === 'pdf' && p.sourceId === source.id && p.index === i && normAngle(p.rotation) === 0 && !p.erased && !p.added)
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
    const params = { name: source.name };
    const what = before.some((p) => p.sourceId === source.id)
      ? tn(
          n,
          '“{name}” is digitally signed. With its pages changed, the PDF you save is a new one, which can’t keep its signature: it is removed, and the document no longer shows as signed by anyone.',
          '“{name}” is digitally signed. With its pages changed, the PDF you save is a new one, which can’t keep its {n} signatures: they are removed, and the document no longer shows as signed by anyone.',
          params,
        )
      : tn(
          n,
          '“{name}” is digitally signed. Together with other pages, the PDF you save is a new one, which can’t keep its signature: it is removed, and the document no longer shows as signed by anyone.',
          '“{name}” is digitally signed. Together with other pages, the PDF you save is a new one, which can’t keep its {n} signatures: they are removed, and the document no longer shows as signed by anyone.',
          params,
        );
    const keep = tn(
      n,
      'To keep it, undo this, and save or sign all the pages of “{name}” as they are, on their own.',
      'To keep them, undo this, and save or sign all the pages of “{name}” as they are, on their own.',
      params,
    );
    const options = { title: t('Editing a signed PDF'), message: `${what}\n\n${keep}`, okText: t('Keep the change'), cancelText: t('Undo it') };
    confirmDialog(options).then((keep) => {
      if (keep) return;
      warned.delete(source.id);
      undo();
    });
  }
});
