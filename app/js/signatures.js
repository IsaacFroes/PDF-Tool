// The Signatures dialog: what the signatures in an opened PDF say, and whether
// they hold up (see verify.js).

import { readSignatures, checkTrust } from './verify.js';
import { $, downloadBlob, escapeHtml, plural, stripExt } from './util.js';

const els = {
  dlg: $('#dlg-signatures'),
  title: $('#sigs-title'),
  summary: $('#sigs-summary'),
  list: $('#sigs-list'),
  foot: $('#sigs-foot'),
};
let session = 0;

const LEVELS = {
  1: 'no changes are allowed',
  2: 'only filling in forms and signing are allowed',
  3: 'only filling in forms, signing and comments are allowed',
};

/** Show the signatures of a source (an opened PDF), checking them as it goes. */
export async function openSignatures(source) {
  const token = ++session;
  els.title.textContent = `Signatures in “${source.name}”`;
  els.summary.textContent = 'Checking…';
  els.list.replaceChildren();
  els.foot.hidden = true;
  els.dlg.showModal();

  let bytes;
  let found;
  try {
    bytes = new Uint8Array(await source.file.arrayBuffer());
    found = await readSignatures(bytes, source.lib);
  } catch (err) {
    if (token === session) els.summary.textContent = `The signatures couldn’t be read: ${err.message}`;
    return;
  }
  if (token !== session) return;
  const { items, ltv, dssCerts } = found;
  const signatures = items.filter((i) => i.type === 'signature').length;
  const timestamps = items.length - signatures;
  els.summary.textContent =
    [plural(signatures, 'signature'), timestamps && plural(timestamps, 'document timestamp')].filter(Boolean).join(' and ') +
    (ltv ? ' · The PDF includes long-term validation data, so they can be checked even after the certificates expire.' : '.');

  const cards = items.map((item, n) => {
    const li = document.createElement('li');
    els.list.append(li);
    render(li, item, undefined, n, source.name, bytes);
    return li;
  });
  // Trust and revocation come from the issuers, one signature at a time.
  for (let n = 0; n < items.length; n++) {
    let trust;
    try {
      trust = await checkTrust(items[n], dssCerts);
    } catch (err) {
      trust = { unavailable: err.code === 'unsupported' ? 'Whether its certificate is trusted can only be checked in PDF Tool for Windows.' : `Its certificate couldn’t be checked: ${err.message}` };
    }
    if (token !== session) return;
    render(cards[n], items[n], trust, n, source.name, bytes);
    if (trust.signer?.trust === 'untrusted' || trust.tsa?.trust === 'untrusted') els.foot.hidden = false;
  }
}

/** Fill a card: the verdict, then the facts behind it. trust is undefined while it's being checked. */
function render(li, item, trust, n, fileName, bytes) {
  const { verdict, problems, warnings } = judge(item, trust);
  const isStamp = item.type === 'timestamp';
  const titles = {
    valid: isStamp ? 'Valid document timestamp' : 'Valid signature',
    warning: isStamp ? 'Document timestamp with warnings' : 'Signature with warnings',
    invalid: isStamp ? 'Invalid document timestamp' : 'Invalid signature',
    pending: isStamp ? 'Document timestamp' : 'Signature',
  };
  li.className = `sig-item ${verdict}`;
  const who = item.name || item.cert?.subject.name || 'Unknown signer';
  const facts = [];
  const fact = (label, value) => value && facts.push(`<dt>${escapeHtml(label)}</dt><dd>${value}</dd>`);

  fact(isStamp ? 'Time' : 'Signed', item.when ? escapeHtml(formatDate(item.when)) + (isStamp ? '' : item.whenSource === 'timestamp'
    ? escapeHtml(` · certified by a timestamp from ${item.timestamp.tsa || 'a timestamp authority'}`)
    : escapeHtml(' · as the signer’s computer said; no timestamp vouches for it')) : '');
  if (item.cert) fact('Certificate', escapeHtml(certificateText(item, trust?.signer)));
  const revocation = revocationText(trust?.signer, trust?.unavailable);
  if (revocation) fact('Revoked?', escapeHtml(revocation));
  if (!isStamp && item.timestamp?.ok && trust?.tsa) {
    fact('Timestamp', escapeHtml(`By ${item.timestamp.tsa}${trust.tsa.trust === 'trusted' ? ', an authority Windows trusts' : trust.tsa.trust === 'untrusted' ? ', an authority this computer doesn’t trust' : ''}.`));
  }
  fact('Document', escapeHtml(documentText(item)));
  if (item.certified) fact('Certification', escapeHtml(`It certifies the document: after it, ${LEVELS[item.certified] ?? LEVELS[2]}.`));
  if (item.reason) fact('Reason', escapeHtml(item.reason));
  if (item.location) fact('Location', escapeHtml(item.location));
  fact('Field', escapeHtml(`“${item.field}”${item.page != null ? `, page ${item.page + 1}` : ''}`));

  const notes = [...problems.map((t) => ['problem', t]), ...warnings.map((t) => ['warning', t])];
  li.innerHTML = `
    <div class="sig-head">
      <span class="sig-icon" aria-hidden="true"><svg class="icon"><use href="#${verdict === 'valid' ? 'i-check' : verdict === 'invalid' ? 'i-x' : verdict === 'warning' ? 'i-alert' : 'i-shield'}"/></svg></span>
      <div><strong>${escapeHtml(titles[verdict])}</strong><div class="sig-who">${escapeHtml(isStamp ? `By ${who}` : `Signed by ${who}`)}</div></div>
      ${trust === undefined ? '<span class="sig-checking">Checking…</span>' : ''}
    </div>
    ${notes.length ? `<ul class="sig-notes">${notes.map(([kind, t]) => `<li class="${kind}">${escapeHtml(t)}</li>`).join('')}</ul>` : ''}
    <dl class="sig-facts">${facts.join('')}</dl>
    ${!item.whole && item.end ? '<button type="button" class="btn sm sig-version">Save the version it signed</button>' : ''}`;
  li.querySelector('.sig-version')?.addEventListener('click', () => {
    downloadBlob(new Blob([bytes.subarray(0, item.end)], { type: 'application/pdf' }), `${stripExt(fileName)} (as signed ${n + 1}).pdf`);
  });
}

/** valid | warning | invalid | pending, with what's wrong. */
function judge(item, trust) {
  const problems = [];
  const warnings = [];
  if (item.integrity === 'changed' || item.integrity === 'invalid') problems.push(item.detail);
  else if (item.integrity === 'unsupported') warnings.push(item.detail);
  if (item.type === 'signature' && item.timestamp && !item.timestamp.ok) warnings.push(`Its timestamp can’t be relied on: ${item.timestamp.detail}`);
  if (item.later?.other) {
    warnings.push('The document was changed after this signature in ways PDF Tool can’t tell apart. To see exactly what was signed, save the version it signed.');
  }
  if (trust?.unavailable) warnings.push(trust.unavailable);
  const signer = trust?.signer;
  if (signer) {
    if (signer.trust === 'broken') problems.push('Its certificate’s chain of authorities isn’t valid.');
    else if (signer.trust === 'untrusted') warnings.push('Its certificate comes from an authority this computer doesn’t trust.');
    else if (signer.trust === 'incomplete') warnings.push('The authority that issued its certificate can’t be found, so it can’t be trusted.');
    if (!signer.timeValid) problems.push('Its certificate wasn’t valid when it signed (expired, or not valid yet).');
    if (signer.revocation === 'revoked') problems.push(signer.detail || 'Its certificate has been revoked.');
    else if (signer.revocation === 'unknown') warnings.push(`Whether its certificate has been revoked can’t be checked now. ${signer.detail ?? ''}`.trim());
  }
  const verdict = problems.length ? 'invalid' : trust === undefined ? 'pending' : warnings.length ? 'warning' : 'valid';
  return { verdict, problems, warnings };
}

function certificateText(item, signer) {
  const issuer = item.cert.issuer.name || 'an unknown authority';
  let text = `Issued by ${issuer}`;
  if (item.cert.notAfter) text += `, valid until ${formatDay(item.cert.notAfter)}`;
  if (signer?.trust === 'trusted') text += '. Windows trusts this authority.';
  else text += '.';
  return text;
}

function revocationText(signer, unavailable) {
  if (unavailable || !signer) return '';
  if (signer.revocation === 'good') return 'No: its issuer says it hasn’t been revoked (checked online now).';
  if (signer.revocation === 'revokedLater') {
    return `Revoked on ${formatDay(new Date(signer.revokedOn))}, after it signed: the signature stays valid.`;
  }
  if (signer.revocation === 'revoked') return signer.revokedOn ? `Yes, on ${formatDay(new Date(signer.revokedOn))}.` : 'Yes.';
  return 'Can’t be checked now.';
}

function documentText(item) {
  if (item.integrity === 'changed') return 'Changed after it was signed.';
  if (item.integrity !== 'valid') return '';
  const later = item.later ?? {};
  const added = [
    later.signatures && plural(later.signatures, 'more signature'),
    later.validation && 'long-term validation data',
    later.timestamps && plural(later.timestamps, 'document timestamp'),
  ].filter(Boolean);
  if (item.whole) return 'Not changed since it was signed.';
  const base = 'Unchanged where it signed.';
  if (later.other) return `${base} It was changed afterwards${added.length ? `, and got ${list(added)}` : ''}.`;
  return added.length ? `${base} Afterwards it only got ${list(added)}, which is allowed.` : base;
}

const list = (parts) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);
const formatDay = (date) => date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const formatDate = (date) =>
  date.toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });

els.dlg.addEventListener('close', () => {
  session++;
  els.list.replaceChildren();
});
