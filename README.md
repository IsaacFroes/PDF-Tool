# PDF Tool

A desktop tool for editing PDFs. Merge files, reorder, rotate and delete pages,
turn images and Word documents into pages, split documents, make PDFs fit a
maximum file size, export pages as images, add or remove passwords, and sign
PDFs with your digital certificate or ID card (such as the Spanish DNIe).
Everything happens on your computer. Files are never uploaded.

PDF Tool is a program of its own for Windows, macOS and Linux. It brings everything it
needs: no browser, Word or anything else has to be installed. It speaks English, Spanish
(Spain) and Portuguese (Brazil).

## Installing

Download it from the [releases page](https://github.com/IsaacFroes/PDF-Tool/releases).

### Windows 10 and 11

**Installer:** run `PDF-Tool-<version>-Setup.exe` and click **Install**. It
installs for your Windows account only, so it doesn't need administrator rights.
Afterwards, open **PDF Tool** from the Start menu (or the desktop shortcut). To
update, run the new version's setup the same way. If an older version is in a
folder only administrators can change (such as `C:\Program Files`), setup
installs the new one for your account and asks Windows' permission once to
remove the old copy.

**Portable:** unzip `PDF-Tool-<version>-portable.zip` anywhere (for example a
USB stick) and run `PDF Tool.exe` inside the `PDF Tool` folder. Nothing is installed.

**From the right-click menu:** right-click PDFs, images or Word documents and choose
**Open in PDF Tool**. Select several first to open them together in one window. On
Windows 11 it may be under **Show more options**. Setup adds it, unless you untick it.

> **"Windows protected your PC"?** The programs aren't code-signed, so Windows
> SmartScreen may warn you the first time. Click **More info**, then **Run anyway**.

**Uninstalling:** Settings > Apps > Installed apps > PDF Tool > Uninstall. PDF Tool's
settings go too (they're in `%APPDATA%\PDF Tool`). Your PDF files are not touched.

**For IT / scripted installs:**

```
PDF-Tool-<version>-Setup.exe /quiet [/dir="C:\path\PDF Tool"] [/nodesktop] [/nomenu]
"%LOCALAPPDATA%\Programs\PDF Tool\Uninstall.exe" /quiet
```

`/nodesktop` leaves out the desktop shortcut and `/nomenu` the right-click menu. The
installer is in Windows' display language when that's Spanish or Portuguese, and in
English otherwise; `/lang=es`, `/lang=pt-BR` or `/lang=en` chooses one.

### macOS

Download `PDF-Tool-<version>-mac-arm64.zip` for a Mac with Apple silicon (M1 or
later) or `PDF-Tool-<version>-mac-x64.zip` for an Intel one, open it, and drag
**PDF Tool** to your Applications folder. PDF Tool isn't registered with Apple, so the
first time macOS refuses to open it: go to **System Settings > Privacy & Security** and
click **Open Anyway**. **Open With** in the Finder offers PDF Tool for the files it opens.

### Linux

On Debian, Ubuntu and their relatives, install the `.deb`:

```
sudo apt install ./PDF-Tool-<version>-linux-x64.deb
```

On others, extract `PDF-Tool-<version>-linux-x64.tar.gz` and run `pdf-tool` in the
`PDF Tool` folder.

Everything works the same as on Windows except digital signatures, which need Windows.

## What it does

| Task | How |
| --- | --- |
| **Merge PDFs** | Add several PDFs (button, Ctrl+O, or drag them onto the window) and click **Save PDF**. |
| **See which file each page comes from** | Every file you add gets a colour, shown along the top of each of its pages and on the file in the sidebar. The first page of each group carries a tab with the file's name; where a group continues on a new row, a short tab marks it. Click a tab to select that whole group of pages. |
| **Reorder pages** | Drag pages. Select several first (Ctrl/Shift+click) to move them together. You can also use the toolbar arrows, Alt+←/→, or **Move to page number** (M). |
| **Insert files at a spot** | Drop files between two pages, or right-click a page and choose **Insert files before/after**. |
| **Rotate** | Hover a page and use its rotate buttons, press R / Shift+R, or use the toolbar. |
| **Images as pages** | Add JPG, PNG, WEBP, GIF or BMP files; each becomes a page. Choose page size, orientation and margin under **Image pages** in the sidebar (applies to new images, or to selected image pages with **Apply to selected images**). Phone photos are turned the right way up. |
| **Word documents** | Add `.docx` files like PDFs; their pages are added as PDF pages, with real (selectable) text. PDF Tool converts them itself, on any computer, without Word. On Windows, if Microsoft Word or LibreOffice happens to be installed, it has them do it instead, so the pages look exactly as in Word; they also convert `.doc`, `.odt` and `.rtf`. |
| **Split** | **Split**: every N pages, custom ranges (`1-3, 4, 5-`), or before each selected page. You get a ZIP, or separate files in a folder you pick. |
| **Extract pages** | Select pages and press E (or right-click → **Save selected pages as PDF**). |
| **Delete / duplicate** | Del and Ctrl+D, or the toolbar. Everything can be undone (Ctrl+Z / Ctrl+Y). |
| **Blank pages** | **Blank page** in the header, or right-click → **Insert blank page after**. |
| **Page numbers** | In the **Save PDF** dialog: format, position, starting number and size. |
| **Maximum file size** | For upload forms with a size limit: in the **Save PDF** dialog, open **File size**, tick **Keep the PDF under a maximum size** and type it in MB (Split has the same option, for each file). PDF Tool makes the PDF only as small as needed, with the best quality that fits: first without losing anything, then by making its photos and scans lighter (text stays text). If that's still not enough, it offers to turn the pages into images. 1 MB counts as 1,000,000 bytes, so the file fits however the site counts. |
| **Passwords** | In the **Save PDF** dialog, open **Password**, tick **Require a password to open the PDF** and type the password twice. The PDF is encrypted with AES-256 (Split has the same option). A password-protected PDF asks for its password when you open it; what you save from it gets the same password (extracted pages too), unless you untick the box to remove it or type another one. |
| **Fill in forms** | Double-click a page of a PDF with fillable fields (or click **Fill in** in the message that appears) and type in its fields, tick its boxes or choose from its lists. Z makes the page larger. What you fill in shows on the page, can be undone, and stays editable in the saved PDF. A place left for a signature says **Sign here**: click it to sign there. |
| **Sign (digital signature)** | Click **Sign** (or open **Digital signature** in the **Save PDF** dialog), choose a certificate and click **Sign and save**. Works with certificates installed in Windows (for example from the FNMT), ID cards in a card reader such as the DNIe (Windows asks for the PIN), and `.pfx`/`.p12` certificate files. The signature shows as a stamp: click **Change place or size…** to drag it anywhere on any page and resize it; open **What the stamp shows** to tick what it shows (name, DNI/NIE, date, time, reason, location, issuer, and your handwritten signature or logo). If the PDF has empty signature fields (boxes left for signatures), choose one under **Sign in**, or click **Sign here** on it in the preview. A trusted timestamp and long-term validation data are added, and the certificate is checked for revocation first. PDF Tool remembers all of this for next time. The password, file size, page numbers and the rest are under **More options**; **Don't sign** goes back to saving without a signature. |
| **Check signatures** | Open a signed PDF and click its **N signatures** badge in the file list (or **Check** in the message that appears). Each signature shows whether the document is unchanged since it was signed, who signed, when, whether the certificate is trusted and not revoked, and what was added afterwards. |
| **Fields for others to sign** | In the **Save PDF** dialog, under **Signature fields for others**, type a name, click **Add a field…** and place the box. Works with or without signing yourself. |
| **PDF to images** | **To images**: PNG or JPG at 72–300 DPI. |
| **Preview** | Double-click a page (or Enter). Arrow keys flip through pages, and Z shows the page larger or whole. |
| **Language** | PDF Tool starts in your system's language if it's Spanish or Portuguese, and in English otherwise. Choose another under **Language** at the bottom of the sidebar; PDF Tool restarts in it. |
| **Light or dark** | PDF Tool follows your system's light or dark mode. Choose one under **Appearance** at the bottom of the sidebar. |

Press **?** in the app for every keyboard shortcut. Ctrl + mouse wheel resizes the thumbnails.

## Good to know

- **Protected PDFs**: PDF Tool opens password-protected PDFs (AES-256, AES-128
  and the older RC4 encryptions) once you type the password, and edits them like
  any other. Some PDFs open without a password but their author restricted
  changing or copying them: PDF Tool asks for their permissions password, and
  without it adds their pages as high-resolution images, which look the same
  but whose text isn't selectable. A forgotten password can't be recovered.
- A signed PDF keeps its signatures when you sign it or save it with the same
  password. Adding, changing or removing its password makes a new PDF, which
  can't keep them (the Save dialog warns you).
- **Forms:** fillable fields keep working when you merge, split, reorder or
  duplicate pages. When two files (or two copies of a page) have a field with
  the same name, the second one gets a number added to its name, so that each
  keeps its own value. Filling in a signed PDF keeps its signatures, unless it
  was certified against any change. The forms' own scripts don't run in PDF
  Tool, so a total that a form works out by itself isn't updated until you open
  it in a program such as Acrobat. A PDF made by printing a form ("Microsoft
  Print to PDF") is only a picture of it, with no fields to fill in or sign in.
- Bookmarks (the outline) from source PDFs aren't carried into the saved file,
  except when you save all of a form's pages in their order, or only add, change
  or remove a PDF's password.
- **Word documents converted by PDF Tool itself** look close to Word, but
  not always the same: a line or a page can break elsewhere, and some things
  aren't drawn (charts and drawings saved as EMF/WMF, text in other scripts
  such as Chinese). It uses free fonts that take the same room as Office's
  (Carlito for Calibri, Caladea for Cambria, Liberation for Arial, Times New
  Roman and Courier New, and the closest of them for other fonts), so the
  result is the same on every computer. Check the pages after adding one.
- **Maximum file size:** a signed PDF kept as it is can't be made smaller
  without breaking its signatures, so PDF Tool tells you instead.

### Digital signatures

- Signing needs the Windows version. The PDF never leaves the app: only a fingerprint
  (SHA-256 hash) of it goes to PDF Tool's own helper on this computer, which signs it
  with your certificate through Windows. Nothing else can use that helper through PDF
  Tool: it doesn't listen on the network, and only PDF Tool's window talks to it.
- **DNIe and other ID cards:** you need a card reader and the card's Windows
  driver (for the DNIe, from the official DNIe website; Windows Update often
  installs it). Insert the card, wait a few seconds and click **Refresh**. The
  DNIe has two certificates: use the one marked **For signing** (FIRMA), not
  the one for logging in. Windows asks for the PIN in its own window.
- Signatures follow PAdES (the European standard for signed PDFs, SHA-256),
  which Adobe Acrobat Reader and validators such as VALIDe or AutoFirma
  check. With a timestamp and long-term validation they are PAdES B-LTA.
- **Trusted timestamp** (on by default, under **Timestamp and long-term
  validation**): a timestamp server certifies, with
  its own clock, when you signed (PAdES B-T), so the time doesn't depend on
  your computer's. It needs internet, and the server receives only a
  fingerprint of the signature, never the document. The default is Sectigo's
  qualified service (free, recognised in the EU); you can type another
  RFC 3161 server, such as ACCV's (`http://tss.accv.es:8318/tsa`). If it
  can't be reached, PDF Tool asks whether to save without a timestamp.
- **Long-term validation** (on by default, **Keep it verifiable for years**):
  after signing, PDF Tool collects the certificates of the chain and the
  issuers' answers saying they weren't revoked (OCSP and CRL), puts them in the
  PDF (PAdES B-LT), and seals everything with a document timestamp (B-LTA). The
  signature can then still be checked after your certificate expires or the
  issuer's services close. It needs internet; the services asked only receive
  certificate numbers, never the document. If some data can't be had, the PDF
  is saved signed and a message says what's missing.
- **Revoked certificates:** before signing, PDF Tool asks the certificate's
  issuer online (OCSP or CRL, through Windows) whether it has been revoked. A
  revoked certificate can't sign. If the answer can't be had (no internet, or
  a certificate from an authority that neither Windows nor the EU Trusted List
  knows), you're asked whether to sign anyway.
- **Signature fields:** a PDF prepared with empty signature fields (a box for
  each person who signs) can be signed in them: choose the field under
  **Sign in** in the Save dialog, and the stamp fills that box. Fields already
  signed aren't offered.
- **Preparing a PDF for others:** under **Signature fields for others**, add a
  named box for each person who must sign and place it on the page. They can
  sign in it with PDF Tool, Adobe Acrobat Reader or AutoFirma. When you sign
  too, the fields are added before your signature, so theirs don't disturb it.
  Adding fields to an already signed PDF (without changing its pages) keeps its
  signatures valid.
- **Certifying:** the first signature of a PDF can certify it (**Certify the
  document**): it then states which changes are allowed afterwards (filling in
  forms and signing; also comments; or none). Readers such as Acrobat show a
  certified document with a blue bar, and flag any change it doesn't allow.
- **Handwritten signature or logo:** open **What the stamp shows**, tick
  **Handwritten signature or logo** and choose an image (a scan or photo of your signature on white paper, whose
  background is made transparent, or a logo), or click **Draw…** to sign with
  the mouse, a pen or a finger. It's kept on this computer for next time. The
  stamp's text can be in any language (Cyrillic, Greek, Chinese…): lines the
  standard PDF font can't show are drawn as images.
- **Language of the stamp:** the stamp's own words ("Digitally signed by",
  "Date", "Reason"…) are in Spanish, Portuguese or English, whichever you
  choose under **Language of the stamp**. It starts in the app's language, so
  you can, for example, use PDF Tool in Portuguese and sign with a Spanish stamp.
- **Checking signatures:** the signatures panel checks, in the app, that the
  bytes each signature covers are unchanged and that the signature
  matches its certificate, and reads the timestamps. Whether the certificate
  comes from a trusted authority and whether it was revoked is asked of
  Windows and the issuers online (needs the Windows version). Windows doesn't
  know every authority on the EU Trusted List (the DNIe's, for one), so PDF
  Tool brings that list and trusts its authorities too, without adding anything
  to Windows. It's the list of the day that version was made; Acrobat Reader
  and VALIDe check the current one. **Save the version it signed** saves the
  document exactly as it was when that signature was made.
- **Several signatures:** open a signed PDF and sign it again, without changing
  its pages: your signature is added after the existing ones (as an incremental
  update) and they all stay valid. The Save dialog says when that's the case. A
  stamp placed where it would cover another one moves beside it, unless you
  put it there yourself.
- Any other change (reordering, rotating, deleting or adding pages, page
  numbers, new properties) makes a new PDF, which can't carry the signatures of
  the original. PDF Tool warns you as soon as you change the pages of a signed
  PDF (once per file; **Undo it** reverts the change), when you open one, and
  before signing. Saving a signed PDF without changes keeps it exactly as it
  is.
- A PDF certified against any change (a certification signature that allows
  none) can't take another signature, and a certified PDF can't get new
  signature fields.

## For developers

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
that PDF Tool starts.

**While changing the page:** `python server.py` serves `app` on
<http://127.0.0.1:8737/>, to try it in a browser without building. The address it prints
ends in `#k=` and a secret made for that run: signing (on Windows) works only in windows
opened with it.

**Updating Electron:** it gets security fixes every few weeks. Change the version and the
checksums in `packaging/electron.json` (they're in the release's `SHASUMS256.txt`),
build, test, and release.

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
  helper.js            talks to the Windows helper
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
  js/forms.js          form fields: reading them, filling them in, and keeping them
                       working in the PDFs made from their pages
  js/form-layer.js     the boxes to fill in over a page in the preview
  js/sign.js           digital signatures: incremental updates, stamp, byte range,
                       long-term validation data, document timestamp, certification,
                       signature fields for others
  js/verify.js         checking signatures: hashes, signature maths, timestamps
  js/der.js            the ASN.1 reader verify.js uses
  js/signatures.js     the Signatures panel
  js/stamp-image.js    the stamp's picture (an image file, or drawn)
  js/guard.js          the warning before editing a signed PDF
  js/dialogs.js        Save / Split / Images / Preview dialogs
  js/desktop.js        the program around the page: files it was opened with, its look,
                       saving
  js/i18n.js           the language in use: t() and tn() look texts up; dates, numbers
  js/locales/          es.js (Spanish, Spain) and pt-BR.js (Portuguese, Brazil)
  vendor/              pdf.js 4.10.38, pdf-lib 1.17.1, SortableJS 1.15.6, JSZip 3.10.1,
                       docx-preview 0.4.1, @pdf-lib/fontkit 1.1.1 (with one fix, see
                       its licence file), and in vendor/fonts the Carlito, Caladea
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
  eu-authorities.txt   the authorities on the EU Trusted List, built into the helper;
                       update-eu-authorities.py writes it
  installer.cs         Setup.exe and Uninstall.exe (one source, built twice)
  shell.cs             the right-click menu and the taskbar identity they set up
  build-unix.sh        builds the macOS and Linux versions
  check.py             checks that a version just built starts and opens files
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
the app sends with each request) and `Lang` in `installer.cs` (Windows' display
language). `desktop/texts.js` has the texts around the page.

## License

PDF Tool is released under the [MIT License](LICENSE): you can use, change
and share it freely, keeping its copyright notice. The libraries and fonts it
includes keep their own licenses, which are in `app/vendor/licenses`. Those of Electron
and of Chromium, inside it, come next to the program: `LICENSE.electron.txt` and
`LICENSES.chromium.html`.
