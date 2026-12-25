<p align="center"><img src="packaging/icon.png" width="96" alt=""></p>

<h1 align="center">PDF Tool</h1>

<p align="center"><b>Merge, split, fill in and sign PDFs on your own computer.</b><br>
Free and open source. No account. Your files are never uploaded.</p>

<p align="center"><a href="https://github.com/IsaacFroes/PDF-Tool/releases/latest"><b>Download PDF Tool</b></a> for Windows, macOS or Linux · <a href="CHANGELOG.md">What's new</a></p>

![PDF Tool with five documents open: their pages in a grid, each file with its own colour, shown half in light mode and half in dark mode](docs/images/pdf-tool.png)

## What it does

- **Combine** PDFs, photos and Word documents into one PDF, with the pages in any order.
- **Straighten a photo of a document** taken with your phone, and make it look like a scan.
- **Rotate, delete and duplicate** pages, or add blank ones. Everything can be undone.
- **Split** a PDF into several, or save only the pages you pick.
- **Fill in forms**, which stay editable in the PDF you save.
- **Write on any page**, even a scan or a PDF without form fields: text, the date, a tick or
  a cross, and a picture of your signature.
- **Erase** part of a page, such as a name or an account number: it's left out of the PDF
  you save, not just covered.
- **Add a watermark** across the pages, such as "Copy for the rental application only" on
  a copy of your ID.
- **Sign** with your digital certificate or an ID card such as the Spanish DNIe, and
  **check** the signatures in PDFs you receive.
- **Make a PDF smaller** to fit an upload limit, or **protect it with a password**.
- **Add page numbers**, or **turn pages into images** (PNG or JPG).
- **Print** the pages as you see them, with what you filled in, wrote and erased.
- **Get your work back** if PDF Tool crashes or the power goes before you save.

It works the same on Windows, macOS and Linux (on a Mac and on Linux it signs with a
certificate file), in English,
Spanish and Portuguese, in light or dark mode. It brings everything it needs: no
browser, Word or anything else has to be installed.

## Installing

### Windows 10 and 11

1. Download `PDF-Tool-<version>-Setup.exe` from the
   [latest release](https://github.com/IsaacFroes/PDF-Tool/releases/latest).
2. Run it and click **Install**. It installs for your Windows account only, so it doesn't
   need administrator rights.
3. Open **PDF Tool** from the Start menu. You can also right-click PDFs, images or Word
   documents and choose **Open in PDF Tool** (on Windows 11 it may be under **Show more
   options**).

> **"Windows protected your PC"?** PDF Tool isn't code-signed, so Windows SmartScreen
> may warn you the first time. Click **More info**, then **Run anyway**.

PDF Tool then keeps itself up to date: it downloads new versions and installs them when you
close it (version 3.0.0 and earlier don't, so run the new version's setup once).

To use PDF Tool without installing it, download `PDF-Tool-<version>-portable.zip` instead,
unzip it anywhere (a USB stick works too) and run `PDF Tool.exe` in the `PDF Tool` folder.

<details>
<summary>Uninstalling, older copies, and installing from a script</summary>

**Uninstalling:** Settings > Apps > Installed apps > PDF Tool > Uninstall. PDF Tool's
settings go too (they're in `%APPDATA%\PDF Tool`). Your PDF files are not touched.

**An older copy in `C:\Program Files`:** setup installs the new version for your account
and asks Windows' permission once to remove the old copy.

**The right-click menu:** setup adds **Open in PDF Tool**, unless you untick it. Select
several files first to open them together in one window.

**For IT / scripted installs:**

```
PDF-Tool-<version>-Setup.exe /quiet [/dir="C:\path\PDF Tool"] [/nodesktop] [/nomenu]
"%LOCALAPPDATA%\Programs\PDF Tool\Uninstall.exe" /quiet
```

`/nodesktop` leaves out the desktop shortcut and `/nomenu` the right-click menu. The
installer is in Windows' display language when that's Spanish or Portuguese, and in
English otherwise; `/lang=es`, `/lang=pt-BR` or `/lang=en` chooses one.

</details>

### macOS

1. Download `PDF-Tool-<version>-mac-arm64.zip` for a Mac with Apple silicon (M1 or later),
   or `PDF-Tool-<version>-mac-x64.zip` for an Intel one.
2. Open it and drag **PDF Tool** to your Applications folder.
3. PDF Tool isn't registered with Apple, so the first time macOS refuses to open it: go to
   **System Settings > Privacy & Security** and click **Open Anyway**.

**Open With** in the Finder then offers PDF Tool for the files it opens.

### Linux

On Debian, Ubuntu and their relatives, download the `.deb` and install it:

```
sudo apt install ./PDF-Tool-<version>-linux-x64.deb
```

On others, extract `PDF-Tool-<version>-linux-x64.tar.gz` and run `pdf-tool` in the
`PDF Tool` folder.

### New versions

PDF Tool looks for a new version on GitHub once a day. Installed on Windows, it updates
itself. On macOS, on Linux and in the portable version it tells you there's one, and
**Download** puts it in your downloads, to install like the first time. To check at once, or
to switch this off, see **Updates** at the bottom of the sidebar.

## How to use it

### Put files together into one PDF

1. Click **Add files**, or drag files onto the window: PDFs, images (JPG, PNG, HEIC, WEBP,
   GIF or BMP) and Word documents.
2. Every file gets its own colour, so you can see where each page came from. Drag the
   pages into order, and hover a page to rotate or delete it.
3. Click **Save PDF**.

### Fill in a form and sign it

![A membership form filled in, with a box that says "Sign here", and the same form after signing, with the signature stamp in that box](docs/images/fill-and-sign.png)

1. Double-click a page that has fields to fill in (or click **Fill in** in the message
   that appears when you add it). Type in its fields, tick its boxes and choose from its lists.
2. Click **Sign here** on the box left for a signature.
3. Choose your certificate and click **Sign and save**.

What you type stays editable in the saved PDF.

### Sign a PDF

<img src="docs/images/sign.png" align="right" width="400" alt="The Sign PDF dialog: a certificate chosen, the signature stamp, and its options">

Click **Sign**, choose a certificate and click **Sign and save**. PDF Tool can sign with:

- certificates installed in Windows (for example from the FNMT);
- ID cards in a card reader, such as the DNIe: put it in the reader and click
  **Refresh**, and Windows asks for your PIN;
- certificate files (`.pfx` or `.p12`).

On a Mac and on Linux, PDF Tool signs with certificate files; certificates installed in
the system and ID cards need the Windows version.

The signature shows on the page as a stamp with your name and the date. You can move it,
resize it, and add your handwritten signature to it. A trusted timestamp is added too, so
the signature can still be checked after your certificate expires.

Signing needs the Windows version.

<br clear="right">

### Make a PDF smaller, or add a password

<img src="docs/images/save.png" align="right" width="400" alt="The Save PDF dialog with a password set and a maximum size of 2 MB">

Both are in the **Save PDF** dialog:

- **File size:** tick **Keep the PDF under a maximum size** and type the limit, such as
  2 MB for an upload form. PDF Tool makes the PDF only as small as needed, with the best
  quality that fits.
- **Password:** tick **Require a password to open the PDF** and type it twice.

**Split** has the same options for each of the files it makes.

<br clear="right">

### Write on a page

![A printed hall booking form open in PDF Tool, with an address, dates, two ticks and a signature written on it, and the signature chosen](docs/images/write.png)

For a form that has nothing to fill in, such as a scan or a printed PDF:

1. Double-click the page, then click the pen at the top (or press **W**).
2. Choose **Text** and click where it goes, then type. **Date** writes today's date, and the
   tick and the cross go where you click.
3. For your signature, choose **Signature**, then **Draw…** or **Picture…** (a photo or scan
   of it), and click where it goes. PDF Tool keeps it on this computer for next time.
4. Click what you wrote to move it, or drag its corner to make it larger. Double-click text to
   change it, and press **Delete** to remove what's chosen.

What you write becomes part of the page, and its text can be searched. A picture of your
signature isn't a digital signature: it proves nothing about who signed. To sign digitally,
use **Sign**.

### Erase part of a page

![An invoice open in PDF Tool with the eraser on, and a box being dragged over the customer's name and address](docs/images/eraser.png)

1. Double-click the page, then click the eraser at the top (or press **E**).
2. Choose **Box** and drag over what you want to erase, or **Circle** and click or drag with
   it like a rubber. The slider, or **+** and **−**, changes the circle's size.
3. Click **Done**, then **Save PDF**. Ctrl+Z takes back the last thing done to that page.

What you erase isn't in the PDF you save, so nobody can uncover it there. For that, the page
is saved as a picture. The rest of its text can still be searched and copied, except for any
piece of text the eraser touched, which is left out whole. Your original file doesn't change.

Form fields stay where they are, with what's typed in them, and keep working. To remove what's
in one, clear it.

### Add a watermark

![PDF Tool's Watermark dialog, with "Copy for the rental application only" repeated across an invoice](docs/images/watermark.png)

1. Click **Watermark** at the top.
2. Type the words, such as *Copy for the rental application only*. Choose whether they're
   repeated all over the page or go once across the middle, their colour, and how strong.
3. Choose **All pages** or **Selected pages only**, and click **Add watermark**.

A watermark makes a copy harder to use for anything else, but it isn't a lock: software for
editing PDFs can take it off. To change it, click **Watermark** again; **Remove watermark**
takes it off.

### Turn a phone photo of a document into a clean page

![PDF Tool's Straighten and clean up dialog: a photo of an invoice taken at an angle on a table, its corners marked, and beside it the same invoice straight, in black and white like a scan](docs/images/photo.png)

1. Add the photo, then right-click its page and choose **Straighten and clean up…** (or click
   the button with four corners at the top of the large preview).
2. PDF Tool finds the page's corners itself. If it misses, drag them onto the page's corners;
   a close-up shows exactly where each one is.
3. Choose the look: **Colour**, **Grey**, or **Black and white, like a scan**, which also
   makes the PDF much smaller. To have the page an exact shape, choose it under **Page shape**.
4. Click **Apply**.

Your photo doesn't change: open the dialog again to change what you chose, or click **Back to
the photo as it was**. HEIC photos from iPhones work too.

### Split a PDF, or save some of its pages

Click **Split** and choose how: every few pages, ranges such as `1-3, 4, 5-`, or before
each page you selected. You get a ZIP file, or separate files in a folder you choose.

To save only some pages, select them (Ctrl+click) and press **E**.

### Check the signatures in a PDF

Open a signed PDF and click its **signatures** badge in the file list. For each signature
you see who signed and when, whether the document has changed since, and whether the
certificate is trusted and not revoked. PDF Tool trusts the authorities Windows trusts and
those on the EU Trusted List.

## Every feature

<details>
<summary>Every feature, and where to find it</summary>

| Task | How |
| --- | --- |
| **Merge PDFs** | Add several PDFs (button, Ctrl+O, or drag them onto the window) and click **Save PDF**. |
| **See which file each page comes from** | Every file you add gets a colour, shown along the top of each of its pages and on the file in the sidebar. The first page of each group carries a tab with the file's name; where a group continues on a new row, a short tab marks it. Click a tab to select that whole group of pages. |
| **Bookmarks** | The bookmarks of the PDFs you add stay in the PDF you save, and go to where their pages are now (one to a page you deleted is left out). A PDF saved from several files also gets a bookmark for each file, named after it, where its pages start, with that file's own bookmarks inside it. PDF viewers show them beside the pages. |
| **Reorder pages** | Drag pages. Select several first (Ctrl/Shift+click) to move them together. You can also use the toolbar arrows, Alt+←/→, or **Move to page number** (M). |
| **Insert files at a spot** | Drop files between two pages, or right-click a page and choose **Insert files before/after**. |
| **Rotate** | Hover a page and use its rotate buttons, press R / Shift+R, or use the toolbar. |
| **Images as pages** | Add JPG, PNG, WEBP, GIF, BMP or HEIC files (the photos of iPhones and many other phones); each becomes a page. Choose page size, orientation and margin under **Image pages** in the sidebar (applies to new images, or to selected image pages with **Apply to selected images**). Phone photos are turned the right way up. |
| **Straighten and clean up a photo** | Right-click an image page and choose **Straighten and clean up…**, or click the four-corners button in its large preview. Drag the corners onto the page's (they start where PDF Tool finds it; **Find the page** looks again and **Whole photo** takes all of it); the arrow keys move the one selected, 10 times as far with Shift. The page is straightened out of the photo the shape it really is, or A4, US Letter or an ID card's. **Grey** evens out shadows and uneven light; **Black and white, like a scan** makes each pixel black or white, and goes into the PDF at 1 bit a pixel, a fraction of the size. The photo itself is kept, so this can be changed, undone, or taken back with **Back to the photo as it was**. If you straighten a page again after erasing or writing on it, what you erased and wrote is taken off (you're asked first), as it would no longer be in the right place; its watermark stays. |
| **Word documents** | Add `.docx` files like PDFs; their pages are added as PDF pages, with real (selectable) text. PDF Tool converts them itself, on any computer, without Word. On Windows, if Microsoft Word or LibreOffice happens to be installed, it has them do it instead, so the pages look exactly as in Word; they also convert `.doc`, `.odt` and `.rtf`. |
| **Split** | **Split**: every N pages, custom ranges (`1-3, 4, 5-`), or before each selected page. You get a ZIP, or separate files in a folder you pick. |
| **Extract pages** | Select pages and press E (or right-click → **Save selected pages as PDF**). |
| **Write on a page** | Right-click a page and choose **Write on the page…**, or press W in the preview. T writes text, D today's date, V a tick, X a cross and S your signature (drawn, or a picture of it). Click what you wrote to choose it: drag it to move it, drag its corner or press + and − to resize it, the arrow keys nudge it, and Delete removes it. Double-click text (or press Enter) to change it. It's saved as part of the page, over what was erased, and under form fields, as PDF viewers show them. Text uses Liberation Sans (like Arial), which writes Latin, Greek and Cyrillic letters. |
| **Watermark** | Click **Watermark** at the top, or right-click a page and choose **Watermark…**. Type the words, choose whether they're repeated all over the page or go once across the middle, grey, red or blue, how strong, and which pages. It rises across each page as it's shown, and turns with it. It's drawn as outlines, so searching the PDF doesn't find it and copying its text leaves it out. Open it again to change it, or click **Remove watermark**. |
| **Erase part of a page** | Right-click a page and choose **Erase part of the page…**, or press E in the preview. B erases with a box and C with a circle, whose size changes with + and −. Comments and links the eraser touches go too. Form fields always stay, and can still be filled in and signed in. |
| **Delete / duplicate** | Del and Ctrl+D, or the toolbar. Everything can be undone (Ctrl+Z / Ctrl+Y). |
| **Blank pages** | **Blank page** in the header, or right-click → **Insert blank page after**. |
| **Page numbers** | In the **Save PDF** dialog: format, position, starting number and size. |
| **Maximum file size** | For upload forms with a size limit: in the **Save PDF** dialog, open **File size**, tick **Keep the PDF under a maximum size** and type it in MB (Split has the same option, for each file). PDF Tool makes the PDF only as small as needed, with the best quality that fits: first without losing anything, then by making its photos and scans lighter (text stays text). If that's still not enough, it offers to turn the pages into images. 1 MB counts as 1,000,000 bytes, so the file fits however the site counts. |
| **Passwords** | In the **Save PDF** dialog, open **Password**, tick **Require a password to open the PDF** and type the password twice. The PDF is encrypted with AES-256 (Split has the same option). A password-protected PDF asks for its password when you open it; what you save from it gets the same password (extracted pages too), unless you untick the box to remove it or type another one. |
| **Fill in forms** | Double-click a page of a PDF with fillable fields (or click **Fill in** in the message that appears) and type in its fields, tick its boxes or choose from its lists. Z makes the page larger. What you fill in shows on the page, can be undone, and stays editable in the saved PDF. A place left for a signature says **Sign here**: click it to sign there. |
| **Sign (digital signature)** | Click **Sign** (or open **Digital signature** in the **Save PDF** dialog), choose a certificate and click **Sign and save**. Works with certificates installed in Windows (for example from the FNMT), ID cards in a card reader such as the DNIe (Windows asks for the PIN), and `.pfx`/`.p12` certificate files (on macOS and Linux, certificate files only). The signature shows as a stamp: click **Change place or size…** to drag it anywhere on any page and resize it; open **What the stamp shows** to tick what it shows (name, DNI/NIE, date, time, reason, location, issuer, and your handwritten signature or logo). If the PDF has empty signature fields (boxes left for signatures), choose one under **Sign in**, or click **Sign here** on it in the preview. A trusted timestamp and long-term validation data are added, and the certificate is checked for revocation first. PDF Tool remembers all of this for next time. The password, file size, page numbers and the rest are under **More options**; **Don't sign** goes back to saving without a signature. |
| **Check signatures** | Open a signed PDF and click its **N signatures** badge in the file list (or **Check** in the message that appears). Each signature shows whether the document is unchanged since it was signed, who signed, when, whether the certificate is trusted and not revoked, and what was added afterwards. |
| **Fields for others to sign** | In the **Save PDF** dialog, under **Signature fields for others**, type a name, click **Add a field…** and place the box. Works with or without signing yourself. |
| **PDF to images** | **To images**: PNG or JPG at 72–300 DPI. |
| **Print** | Click the printer at the top (or Ctrl+P) to print every page, or right-click a page and choose **Print this page…** (**Print N pages…** with several selected). Your system's print dialog opens, to choose the printer, the copies and the paper. Each page prints as PDF Tool shows it: turned as it is, with what you filled in, wrote and erased. |
| **Preview** | Double-click a page (or Enter). Arrow keys flip through pages, and Z shows the page larger or whole. Ctrl+Z and Ctrl+Y there undo and redo only what was done to the page shown. |
| **Get unsaved work back** | If PDF Tool closes without warning before you've saved (it crashes, the power goes, or Windows shuts down), it offers your work back the next time it starts: it opens the files again from where they were and does to their pages what you had done. A file that was moved or deleted since can't be opened again, and PDF Tool tells you which. A password-protected PDF asks for its password again. |
| **Language** | PDF Tool starts in your system's language if it's Spanish or Portuguese, and in English otherwise. Choose another under **Language** at the bottom of the sidebar; PDF Tool restarts in it. |
| **Light or dark** | PDF Tool follows your system's light or dark mode. Choose one under **Appearance** at the bottom of the sidebar. |
| **Updates** | PDF Tool looks for a new version once a day. Under **Updates**, at the bottom of the sidebar, you can check at once, or choose **Off**. |

Press **?** in the app for every keyboard shortcut. Ctrl + mouse wheel resizes the thumbnails.

</details>

## Questions

<details>
<summary><b>Are my files uploaded anywhere?</b></summary>

No. Everything happens on your computer, and PDF Tool works without internet. It goes
online only for two things:

- **Signing and checking signatures**, to ask the certificates' issuers and a timestamp
  service. They receive certificate numbers and a fingerprint of the signature, never the
  document.
- **New versions**: once a day it asks GitHub whether there's one. GitHub sees your internet
  address, as with any web page you open, and nothing about you or your files is sent.
  Choose **Off** under **Updates**, at the bottom of the sidebar, to stop it.

</details>

<details>
<summary><b>What does PDF Tool keep on my computer?</b></summary>

Your settings (language, appearance and the choices in its dialogs) and, if you add one,
a picture of your signature, for next time. While you have unsaved changes, it also keeps
a note of them, to offer them back if it closes without warning: where each file is, and
what you did to its pages, including what you typed or wrote on them and pictures of
signatures. Not the files themselves, and never a password: what you type in a form's
password fields is left out too (those show as dots while you type, and are never drawn
on the page). The note is deleted when you save
everything or close the window, and it's kept in the **Recovery** folder of PDF Tool's
settings folder: `%APPDATA%\PDF Tool` on Windows, `~/Library/Application Support/PDF Tool`
on macOS and `~/.config/PDF Tool` on Linux.

</details>

<details>
<summary><b>Can I open PDFs that have a password?</b></summary>

Yes. PDF Tool opens password-protected PDFs (AES-256, AES-128 and the older RC4
encryptions) once you type the password, and edits them like any other. What you save
from them gets the same password (extracted pages too), unless you untick the box to
remove it or type another one.

Some PDFs open without a password, but their author restricted changing or copying them.
PDF Tool asks for their permissions password, and without it adds their pages as
high-resolution images, which look the same but whose text isn't selectable. A forgotten
password can't be recovered.

</details>

<details>
<summary><b>Why does PDF Tool warn me when I change a signed PDF?</b></summary>

A signature covers the document exactly as it was signed. You can sign a signed PDF
again, fill in its forms or save it with the same password, and its signatures stay
valid. Reordering, rotating, deleting or adding pages, erasing part of one, page numbers,
or adding, changing or removing its password make a new PDF, which can't carry the
signatures of the original. PDF Tool tells you as soon as you change the pages of a signed
PDF, and **Undo it** reverts the change.

A signed PDF kept as it is can't be made smaller either, as that would break its
signatures.

</details>

<details>
<summary><b>My DNIe or ID card isn't listed when I sign</b></summary>

You need a card reader and the card's Windows driver (for the DNIe, from the official
DNIe website; Windows Update often installs it). Insert the card, wait a few seconds and
click **Refresh**. The DNIe has two certificates: use the one marked **For signing**
(FIRMA), not the one for logging in. Windows asks for the PIN in its own window.

</details>

<details>
<summary><b>Can I sign on a Mac or on Linux?</b></summary>

Yes, with a certificate file (`.pfx` or `.p12`): timestamps, long-term validation, the
revocation check and the rest work as on Windows. A certificate in the Mac's Keychain can
be saved as a file in Keychain Access (**File > Export Items**, as `.p12`), and one in
Firefox under **Settings > Privacy & Security > View Certificates > Your Certificates >
Backup**. ID cards such as the DNIe, and checking whether the certificate of a signature
in a PDF you receive is trusted, need the Windows version.

</details>

<details>
<summary><b>A Word document looks a little different</b></summary>

PDF Tool converts Word documents (`.docx`) itself, without Word. The result is close to
Word but not always the same: a line or a page can break elsewhere, and some things
aren't drawn (charts and drawings saved as EMF/WMF, text in other scripts such as
Chinese). It uses free fonts that take the same room as Office's (Carlito for Calibri,
Caladea for Cambria, Liberation for Arial, Times New Roman and Courier New, and the
closest of them for other fonts), so the result is the same on every computer. Check
the pages after adding one.

On Windows, if Microsoft Word or LibreOffice happens to be installed, PDF Tool has them
convert the document instead, so the pages look exactly as in Word. They also convert
`.doc`, `.odt` and `.rtf` files.

</details>

<details>
<summary><b>Do forms keep working after I merge or split them?</b></summary>

Yes. Fillable fields keep working when you merge, split, reorder or duplicate pages.
When two files (or two copies of a page) have a field with the same name, the second one
gets a number added to its name, so that each keeps its own value. Filling in a signed
PDF keeps its signatures, unless it was certified against any change.

A form's own scripts don't run in PDF Tool, so a total that a form works out by itself
isn't updated until you open it in a program such as Acrobat. A PDF made by printing a
form ("Microsoft Print to PDF") is only a picture of it, with no fields to fill in or
sign in.

</details>

<details>
<summary><b>What happens to bookmarks?</b></summary>

They're kept. Each one goes to where its page is in the PDF you save, and one to a page
you deleted is left out. A PDF saved from several files also gets a bookmark for each
file, where its pages start, with that file's own bookmarks inside it.

</details>

## Digital signatures in detail

<details>
<summary>Standards, timestamps, long-term validation, revocation, certifying and more</summary>

- The PDF never leaves the app: only a fingerprint (SHA-256 hash) of it is signed, on
  Windows by PDF Tool's own helper through Windows, and on macOS and Linux by PDF Tool
  itself with your certificate file. Nothing else can sign through PDF Tool: it doesn't
  listen on the network, and only PDF Tool's window can ask.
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
  issuer online (OCSP or CRL) whether it has been revoked. A revoked
  certificate can't sign. If the answer can't be had (no internet, or a
  certificate from an authority PDF Tool doesn't trust), you're asked whether
  to sign anyway. PDF Tool trusts the authorities on the EU Trusted List and,
  on Windows, those Windows trusts; on macOS and Linux, those of the list built
  into PDF Tool (Mozilla's, which Firefox uses).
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
- Any other change (reordering, rotating, deleting or adding pages, erasing
  part of one, page numbers, new properties) makes a new PDF, which can't carry
  the signatures of the original. PDF Tool warns you as soon as you change the pages of a signed
  PDF (once per file; **Undo it** reverts the change), when you open one, and
  before signing. Saving a signed PDF without changes keeps it exactly as it
  is.
- A PDF certified against any change (a certification signature that allows
  none) can't take another signature, and a certified PDF can't get new
  signature fields.

</details>

## For developers

How PDF Tool is made, built, tested and translated is in [DEVELOPING.md](DEVELOPING.md), and its look in [DESIGN.md](DESIGN.md).

## License

PDF Tool is released under the [MIT License](LICENSE): you can use, change
and share it freely, keeping its copyright notice. The libraries and fonts it
includes keep their own licenses, which are in `app/vendor/licenses`. HEIC photos are opened
with libheif and libde265, which are under the GNU Lesser General Public License, version 3:
`app/vendor/licenses/libheif-LICENSE.txt` says which versions they are, where their sources
are, and how to put another build in their place. Those of Electron
and of Chromium, inside it, come next to the program: `LICENSE.electron.txt` and
`LICENSES.chromium.html`.
