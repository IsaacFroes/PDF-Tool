// The Signatures dialog: what the signatures in an opened PDF say, and whether
// they hold up (see verify.js).

import { readSignatures, checkTrust } from './verify.js';
import { t, tn, locale, formatDay, formatDateTime } from './i18n.js';
import { $, downloadBlob, escapeHtml, pickSaveLocation, stripExt } from './util.js';
import { toast } from './ui.js';

const els = {
  dlg: $('#dlg-signatures'),
  title: $('#sigs-title'),
  summary: $('#sigs-summary'),
  list: $('#sigs-list'),
  foot: $('#sigs-foot'),
};
let session = 0;

/** What a certification allows, by level (translated where it's used). */
const LEVELS = {
  1: 'no changes are allowed',
  2: 'only filling in forms and signing are allowed',
  3: 'only filling in forms, signing and comments are allowed',
};

/** Show the signatures of a source (an opened PDF), checking them as it goes. */
export async function openSignatures(source) {
  const token = ++session;
  els.title.textContent = t('Signatures in “{name}”', { name: source.name });
  els.summary.textContent = t('Checking…');
  els.list.replaceChildren();
  els.foot.hidden = true;
  els.dlg.showModal();

  let bytes;
  let found;
  try {
    bytes = new Uint8Array(await source.file.arrayBuffer());
    found = await readSignatures(bytes, source.lib);
  } catch (err) {
    if (token === session) els.summary.textContent = t('The signatures couldn’t be read: {reason}', { reason: err.message });
    return;
  }
  if (token !== session) return;
  const { items, ltv, dssCerts } = found;
  const signatures = items.filter((i) => i.type === 'signature').length;
  const timestamps = items.length - signatures;
  const signed = tn(signatures, '{n} signature', '{n} signatures');
  const stamped = tn(timestamps, '{n} document timestamp', '{n} document timestamps');
  const counts = signatures && timestamps ? t('{signatures} and {timestamps}', { signatures: signed, timestamps: stamped }) : timestamps ? stamped : signed;
  els.summary.textContent = ltv
    ? `${counts} · ${t('The PDF includes long-term validation data, so they can be checked even after the certificates expire.')}`
    : `${counts}.`;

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
      trust = {
        unavailable: err.code === 'unsupported'
          ? t('Whether its certificate is trusted can only be checked in PDF Tool for Windows.')
          : t('Its certificate couldn’t be checked: {reason}', { reason: err.message }),
      };
    }
    if (token !== session) return;
    render(cards[n], items[n], trust, n, source.name, bytes);
    if ([trust.signer, trust.tsa].some((x) => x?.trust === 'untrusted' || x?.trust === 'incomplete')) els.foot.hidden = false;
  }
}

/** Fill a card: the verdict, then the facts behind it. trust is undefined while it's being checked. */
function render(li, item, trust, n, fileName, bytes) {
  const { verdict, problems, warnings } = judge(item, trust);
  const isStamp = item.type === 'timestamp';
  const titles = {
    valid: isStamp ? t('Valid document timestamp') : t('Valid signature'),
    warning: isStamp ? t('Document timestamp with warnings') : t('Signature with warnings'),
    invalid: isStamp ? t('Invalid document timestamp') : t('Invalid signature'),
    pending: isStamp ? t('Document timestamp') : t('Signature'),
  };
  li.className = `sig-item ${verdict}`;
  const who = item.name || item.cert?.subject.name || t('Unknown signer');
  const facts = [];
  const fact = (label, value) => value && facts.push(`<dt>${escapeHtml(label)}</dt><dd>${value}</dd>`);

  if (item.when) {
    const source = isStamp ? '' : item.whenSource === 'timestamp'
      ? t('certified by a timestamp from {tsa}', { tsa: item.timestamp.tsa || t('a timestamp authority') })
      : t('as the signer’s computer said; no timestamp vouches for it');
    fact(isStamp ? t('When') : t('Signed'), escapeHtml([formatDateTime(item.when), source].filter(Boolean).join(' · ')));
  }
  if (item.cert) fact(t('Certificate'), escapeHtml(certificateText(item, trust?.signer)));
  const revocation = revocationText(trust?.signer, trust?.unavailable);
  if (revocation) fact(t('Revoked?'), escapeHtml(revocation));
  if (!isStamp && item.timestamp?.ok && trust?.tsa) {
    const params = { tsa: item.timestamp.tsa };
    fact(t('Timestamp'), escapeHtml(
      trust.tsa.trustedBy === 'eu' ? t('By {tsa}, an authority on the EU Trusted List.', params) :
      trust.tsa.trust === 'trusted' ? t('By {tsa}, an authority Windows trusts.', params) :
      trust.tsa.trust === 'untrusted' ? t('By {tsa}, an authority this computer doesn’t trust.', params) :
      t('By {tsa}.', params),
    ));
  }
  fact(t('Document'), escapeHtml(documentText(item)));
  if (item.certified) fact(t('Certification'), escapeHtml(t('It certifies the document: after it, {changes}.', { changes: t(LEVELS[item.certified] ?? LEVELS[2]) })));
  if (item.reason) fact(t('Reason'), escapeHtml(item.reason));
  if (item.location) fact(t('Location'), escapeHtml(item.location));
  fact(t('Field'), escapeHtml(item.page != null ? t('“{name}”, page {n}', { name: item.field, n: item.page + 1 }) : `“${item.field}”`));

  const notes = [...problems.map((text) => ['problem', text]), ...warnings.map((text) => ['warning', text])];
  li.innerHTML = `
    <div class="sig-head">
      <span class="sig-icon" aria-hidden="true"><svg class="icon"><use href="#${verdict === 'valid' ? 'i-check' : verdict === 'invalid' ? 'i-x' : verdict === 'warning' ? 'i-alert' : 'i-shield'}"/></svg></span>
      <div><strong>${escapeHtml(titles[verdict])}</strong><div class="sig-who">${escapeHtml(isStamp ? t('By {name}', { name: who }) : t('Signed by {name}', { name: who }))}</div></div>
      ${trust === undefined ? `<span class="sig-checking">${escapeHtml(t('Checking…'))}</span>` : ''}
    </div>
    ${notes.length ? `<ul class="sig-notes">${notes.map(([kind, text]) => `<li class="${kind}">${escapeHtml(text)}</li>`).join('')}</ul>` : ''}
    <dl class="sig-facts">${facts.join('')}</dl>
    ${!item.whole && item.end ? `<button type="button" class="btn sm sig-version">${escapeHtml(t('Save the version it signed'))}</button>` : ''}`;
  li.querySelector('.sig-version')?.addEventListener('click', async () => {
    const name = t('{name} (as signed {n}).pdf', { name: stripExt(fileName), n: n + 1 });
    const blob = new Blob([bytes.subarray(0, item.end)], { type: 'application/pdf' });
    try {
      const place = await pickSaveLocation(name, t('PDF document'), 'application/pdf', '.pdf');
      if (place) await place.write(blob);
      else downloadBlob(blob, name);
    } catch (err) {
      if (err.name !== 'AbortError') toast(err.message, { type: 'error' });
    }
  });
}

/** valid | warning | invalid | pending, with what's wrong. */
function judge(item, trust) {
  const problems = [];
  const warnings = [];
  if (item.integrity === 'changed' || item.integrity === 'invalid') problems.push(item.detail);
  else if (item.integrity === 'unsupported') warnings.push(item.detail);
  if (item.type === 'signature' && item.timestamp && !item.timestamp.ok) {
    warnings.push(t('Its timestamp can’t be relied on: {reason}', { reason: item.timestamp.detail }));
  }
  if (item.later?.other) {
    warnings.push(t('The document was changed after this signature in ways PDF Tool can’t tell apart. To see exactly what was signed, save the version it signed.'));
  }
  if (trust?.unavailable) warnings.push(trust.unavailable);
  const signer = trust?.signer;
  if (signer) {
    if (signer.trust === 'broken') problems.push(t('Its certificate’s chain of authorities isn’t valid.'));
    else if (signer.trust === 'untrusted') warnings.push(t('Its certificate comes from an authority this computer doesn’t trust.'));
    else if (signer.trust === 'incomplete') warnings.push(t('The authority that issued its certificate can’t be found, so it can’t be trusted.'));
    if (!signer.timeValid) problems.push(t('Its certificate wasn’t valid when it signed (expired, or not valid yet).'));
    if (signer.revocation === 'revoked') problems.push(signer.detail || t('Its certificate has been revoked.'));
    else if (signer.revocation === 'unknown') {
      warnings.push([t('Whether its certificate has been revoked can’t be checked now.'), signer.detail].filter(Boolean).join(' '));
    }
  }
  const verdict = problems.length ? 'invalid' : trust === undefined ? 'pending' : warnings.length ? 'warning' : 'valid';
  return { verdict, problems, warnings };
}

function certificateText(item, signer) {
  const issuer = item.cert.issuer.name || t('an unknown authority');
  const text = item.cert.notAfter
    ? t('Issued by {issuer}, valid until {date}.', { issuer, date: formatDay(item.cert.notAfter) })
    : t('Issued by {issuer}.', { issuer });
  if (signer?.trust !== 'trusted') return text;
  return `${text} ${signer.trustedBy === 'eu' ? t('This authority is on the EU Trusted List.') : t('Windows trusts this authority.')}`;
}

function revocationText(signer, unavailable) {
  if (unavailable || !signer) return '';
  if (signer.revocation === 'good') return t('No: its issuer says it hasn’t been revoked (checked online now).');
  if (signer.revocation === 'revokedLater') {
    return t('Revoked on {date}, after it signed: the signature stays valid.', { date: formatDay(signer.revokedOn) });
  }
  if (signer.revocation === 'revoked') return signer.revokedOn ? t('Yes, on {date}.', { date: formatDay(signer.revokedOn) }) : t('Yes.');
  return t('Can’t be checked now.');
}

function documentText(item) {
  if (item.integrity === 'changed') return t('Changed after it was signed.');
  if (item.integrity !== 'valid') return '';
  const later = item.later ?? {};
  const added = [
    later.signatures && tn(later.signatures, '{n} more signature', '{n} more signatures'),
    later.validation && t('long-term validation data'),
    later.timestamps && tn(later.timestamps, '{n} document timestamp', '{n} document timestamps'),
  ].filter(Boolean);
  if (item.whole) return t('Not changed since it was signed.');
  const things = list(added);
  if (later.other) {
    return added.length
      ? t('Unchanged where it signed. It was changed afterwards, and got {things}.', { things })
      : t('Unchanged where it signed. It was changed afterwards.');
  }
  return added.length ? t('Unchanged where it signed. Afterwards it only got {things}, which is allowed.', { things }) : t('Unchanged where it signed.');
}

const list = (parts) => new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(parts);

els.dlg.addEventListener('close', () => {
  session++;
  els.list.replaceChildren();
});
