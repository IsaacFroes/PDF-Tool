# Developing PDF Tool

What PDF Tool does and how to use it is in the [README](README.md); its look, colours
and type in [DESIGN.md](DESIGN.md); what each version brought in
[CHANGELOG.md](CHANGELOG.md).

**How it's made:** the app is the web page in `app`, drawn by
[Electron](https://www.electronjs.org), which comes with it. The page runs in a sandbox
and can't reach the network. `desktop` opens the windows and gives the page its files;
on Windows, a small helper signs with the certificates there.

**Build the Windows version:** double-click `build.cmd`, or run
`powershell -ExecutionPolicy Bypass -File build.ps1 [-Version 1.2.3]`. It needs nothing
installed beyond Windows itself (PowerShell and the built-in .NET Framework C#
compiler); the first time, it downloads Electron and checks it against the checksum in
`packaging/electron.json`. It writes:

```
dist\PDF-Tool-<version>-Setup.exe
dist\PDF-Tool-<version>-portable.zip
dist\SHA256SUMS.txt
```

`Start PDF Tool.bat` opens the version just built, without installing it.

**Build the macOS and Linux versions:** run `packaging/build-unix.sh` on a Mac or on
Linux. `.github/workflows/packages.yml` does it on GitHub's machines, and checks there
that PDF Tool starts, opens files and signs.

**Releasing:** installed copies update themselves from the latest release on GitHub
(`desktop/updates.js`), so what they look for has to be there:

- the tag is `v<version>`, and the release is marked as the latest, not as a pre-release;
- the files keep the names the builds give them: `PDF-Tool-<version>-` followed by
  `Setup.exe`, `portable.zip`, `mac-arm64.zip`, `mac-x64.zip`, `linux-x64.deb` and
  `linux-x64.tar.gz`;
- one `SHA256SUMS.txt` has the checksums of all of them. A file that isn't in it, or doesn't
  match it, isn't installed. Upload it with the rest before publishing the release;
- `CHANGELOG.md` gets the new version at the top, with its date and what it brings, in the
  words of the release's notes.

On Windows, PDF Tool runs the new version's `Setup.exe /quiet /update /dir=<its folder>` when
it closes, with `/open` when it has to open again. Setup puts everything back if it can't
replace a file. Every later version must accept the same options.

**While changing the page:** `python server.py` serves `app` on
<http://127.0.0.1:8737/>, to try it in a browser without building. The address it prints
ends in `#k=` and a secret made for that run: signing (on Windows) works only in windows
opened with it.

**Updating Electron:** it gets security fixes every few weeks. Change the version and the
checksums in `packaging/electron.json` (they're in the release's `SHASUMS256.txt`),
build, test, and release.

**Updating pdf.js:** `drawAnnotations()` in `app/js/pdfjs.js` relies on `_intentStates`,
an undocumented part of it, to draw the form fields of a locked PDF by themselves after
something was erased under them. Check that it still works: erase over a field of a PDF
restricted against changes, added as images. The field stays, and nothing that was under it
shows through.

**Updating the EU Trusted List:** countries add and withdraw authorities all the time, so
before a release run `python packaging/update-eu-authorities.py` (it says at the top what
it needs). It takes a country's list only if its signature is good, and writes
`packaging/eu-authorities.txt`, whose first lines say the date and the countries whose list
couldn't be had.

The version comes from `packaging\VERSION`. Bump it before sharing a new
release, so installed copies show **Update** instead of **Reinstall**.

```
build.cmd / build.ps1  builds the Windows version into dist\ (see above)
Start PDF Tool.bat     opens the version just built
server.py              serves app/ to a browser, for development only (Python standard
                       library; on Windows it signs through PowerShell and signing.cs)
desktop/               PDF Tool as a program, around the page (Electron)
  main.js              windows, the page's files, files opened with PDF Tool, saving
  preload.js           what the page can ask of main.js
  helper.js            talks to the Windows helper, and on macOS and Linux to signer.js
  signer.js            signing with certificate files on macOS and Linux: the helper's
                       inspect, check, sign, timestamp and validation answers, in
                       JavaScript (PKCS #12, CMS, OCSP, CRLs, RFC 3161 timestamps)
  updates.js           looks for new versions on GitHub, downloads and installs them
  recovery.js          unsaved work, kept in the settings folder's Recovery to get it back
                       after a crash: where the files are and what was done to their pages
  print.js             printing: the pages as pictures in a hidden window, printed through
                       the system's own dialog
  texts.js             the texts outside the page, in its three languages
app/                   the web app itself
  index.html           page structure, dialogs and icons
  css/styles.css       styling: light and dark, each file's divider colours
  js/theme.js          applies the chosen appearance before the page is drawn
  js/main.js           wiring: buttons, keyboard, drag-and-drop of files
  js/store.js          app state and undo/redo
  js/actions.js        page-list edits (move, rotate, duplicate…)
  js/grid.js           the page grid, selection and drag-to-reorder
  js/sources.js        opening PDFs, images and Word documents (asks for passwords)
  js/heic.js           HEIC and HEIF photos: told by their bytes, decoded by libheif in
                       a worker (js/heic-worker.js)
  js/photo.js          photos of documents: finding the page's corners, straightening
                       it out of the photo, the scan look, and 1-bit images in a PDF
  js/pictures.js       an image page's picture: its image's, or what's made of it once
                       straightened (page.photo), made again when needed and kept a while
  js/photo-dialog.js   the Straighten and clean up dialog: the corners, the look, the shape
  js/documents.js      Word documents to PDF: through Word or LibreOffice when the
                       helper has them, else docx-pdf.js
  js/docx-pdf.js       PDF Tool's own .docx converter: docx-preview lays the document
                       out, it's split into pages, and drawn into a PDF with pdf-lib
  js/compress.js       making a PDF fit a maximum size (lossless packing, images
                       recompressed, or pages as images)
  js/crypt.js          password-protected PDFs: decrypting them (RC4, AES-128,
                       AES-256) and protecting them (AES-256)
  js/render.js         drawing pages and thumbnails
  js/export.js         building PDFs, page numbers, split plans, images
  js/outline.js        bookmarks in the PDFs made: the files' own, and one for each file
  js/forms.js          form fields: reading them, filling them in, and keeping them
                       working in the PDFs made from their pages
  js/form-layer.js     the boxes to fill in over a page in the preview
  js/added.js          what's written on a page, and its watermark: their size and
                       place, drawing them on a canvas, and in a PDF as text, lines,
                       pictures and outlines
  js/writer.js         writing in the preview: text, the date, a tick or a cross, and
                       a signature; choosing, moving, resizing and changing it
  js/watermark.js      the Watermark dialog: words across pages (drawn by added.js)
  js/erase.js          the parts erased of a page: painting them, and what they touch
  js/eraser.js         the eraser in the preview: box, circle and its size
  js/flatten.js        an erased page in a saved PDF: a picture of what's left, with
                       its text still searchable
  js/sign.js           digital signatures: incremental updates, stamp, byte range,
                       long-term validation data, document timestamp, certification,
                       signature fields for others
  js/verify.js         checking signatures: hashes, signature maths, timestamps
  js/der.js            the ASN.1 reader verify.js uses
  js/signatures.js     the Signatures panel
  js/stamp-image.js    the stamp's picture (an image file, or drawn), and the pad to
                       draw a signature on
  js/guard.js          the warning before editing a signed PDF
  js/dialogs.js        Save / Split / Images / Preview dialogs
  js/desktop.js        the program around the page: files it was opened with, its look,
                       saving
  js/recovery.js       keeping the page list soon after each change, and getting it back
                       when PDF Tool closed without saving it
  js/print.js          printing: draws the pages for desktop/print.js
  js/updates.js        what the sidebar says about new versions
  js/i18n.js           the language in use: t() and tn() look texts up; dates, numbers
  js/locales/          es.js (Spanish, Spain) and pt-BR.js (Portuguese, Brazil)
  vendor/              pdf.js 4.10.38, pdf-lib 1.17.1, SortableJS 1.15.6, JSZip 3.10.1,
                       docx-preview 0.4.1, @pdf-lib/fontkit 1.1.1 (with one fix, see
                       its licence file), libheif 1.23.7 with libde265 1.0.15 as
                       WebAssembly (in vendor/libheif, under the LGPL 3: see its
                       licence file), and in vendor/fonts the Carlito, Caladea
                       and Liberation fonts and, in vendor/fonts/ui, Archivo, the
                       app's own typeface (licences in vendor/licenses)
packaging/
  helper.cs            PDF Tool Helper.exe: answers signing requests from the app, and
                       gathers the files selected in the right-click menu
  signing.cs           lists Windows certificates (incl. DNIe), creates the CMS
                       signatures, gets timestamps, collects OCSP/CRL validation
                       data and checks trust and revocation; converts Word
                       documents through Word or LibreOffice; built into
                       the helper, and loaded by server.py through PowerShell
                       when run from source
  eu-authorities.txt   the authorities on the EU Trusted List, built into the helper
                       and beside signer.js; update-eu-authorities.py writes it
  installer.cs         Setup.exe and Uninstall.exe (one source, built twice)
  shell.cs             the right-click menu and the taskbar identity they set up
  build-unix.sh        builds the macOS and Linux versions
  check.py             checks that a version just built starts, opens files and signs
  electron.json        which Electron to use, and its checksums
  app.manifest         runs without admin rights; DPI aware
  pdftool.ico, pdftool.icns, icon.png, logo.png
  VERSION
```

**Translations:** texts are written in English, in the code and in
`index.html`. In JavaScript, wrap each in `t('…')`, with `{name}` placeholders
(`t('Page {n}', { n })`), or in `tn(count, 'one', 'other')` when it depends on
a number. `app/js/locales/es.js` and `pt-BR.js` map each English text to its
translation (a pair `[one, other]` for `tn`); a text missing there shows in
English. Key names are spelled `kbd:` plus the English name (`kbd:Shift`).
`index.html` is translated when PDF Tool starts, so a new label there only
needs its entries in the locale files. The Windows programs keep their own
short tables: `Texts` in `signing.cs` (the helper's messages, in the language
the app sends with each request; `TEXTS` in `desktop/signer.js` has the same for
macOS and Linux) and `Lang` in `installer.cs` (Windows' display language). `desktop/texts.js` has the texts around the page.
