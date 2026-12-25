# Changelog

What each version of PDF Tool brought, newest first. The latest one is on the
[Releases](https://github.com/IsaacFroes/PDF-Tool/releases/latest) page.

## 3.3.0 (25 December 2026)

- **The bookmarks of the PDFs you add are kept**, pointing to their pages in their new
  places, also after you reorder or remove pages. In a PDF saved from several files, each
  file's bookmarks sit under the bookmark for that file.
- **Sign on a Mac and on Linux** with a certificate file (`.pfx` or `.p12`): with a
  timestamp, long-term validation and the check that the certificate hasn't been revoked,
  as on Windows. A certificate in the Mac's Keychain or in Firefox can be saved as a file.
- In the Sign dialog, a wrong password puts you straight back in the password field, and
  the certificate file is chosen with a button in PDF Tool's language.

## 3.2.0 (25 December 2026)

- **Write on any page**, even a scan or a PDF without form fields: text, today's date, a
  tick, a cross or a picture of your signature.
- **A watermark** across the pages, such as "Copy for the rental application only" on a
  copy of your ID.
- **HEIC photos**, the ones iPhones and many other phones take, open like any other image.
- **Straighten and clean up a phone photo of a document**, in colour, grey, or black and
  white like a scan.
- **Print** the pages as PDF Tool shows them, with what you filled in, wrote and erased.
- **A bookmark for each file** in a PDF saved from several, where its pages start.
- **Get your work back** if PDF Tool crashes, the power goes or Windows shuts down before
  you save.
- Fixed: password fields in forms now show dots while you type.

## 3.1.1 (20 December 2026)

- Fixed: **erased text could still be read under some form fields**, in the preview and in
  the PDF saved. It happened only in PDFs added as images, usually ones their author locked
  against changes. If you erased something in a PDF like that with 3.1.0, check the PDF
  you saved.
- Fixed: with the eraser on, part of the page could be cut off at the top and bottom.
- Fixed: in light mode, the outline of the button the keyboard is on was hard to see in the
  preview.
- The eraser's bar starts with how to use it, and is slimmer.

## 3.1.0 (20 December 2026)

- **An eraser**: drag a box over what you want to erase, or use a circle that follows the
  mouse. What you erase isn't in the PDF you save, not just covered. Form fields stay and
  keep working.
- **Updates by itself on Windows**: PDF Tool downloads a new version, checks it and installs
  it when you close it. On macOS, on Linux and in the portable version it says there's one
  and downloads it when asked. It can be switched off under **Updates**.
- **Undo for one page**: with a page open in the preview, Ctrl+Z and Ctrl+Y undo and redo
  only what was done to that page.
- Fixed: after filling in a field in the preview and turning the page, the keyboard
  shortcuts stopped working.

## 3.0.0 (16 December 2026)

- **A program of its own.** PDF Tool used to open in your web browser. Now it has its own
  window, taskbar button and icon, and needs nothing else installed, also on macOS and
  Linux, where it needed Python before.
- **"Open in PDF Tool"** in the right-click menu of PDFs, images and Word documents on
  Windows. Several files selected open together in one window.
- **Valid EU signatures are recognised**: PDF Tool includes the EU Trusted List, so
  signatures made with a Spanish DNIe, for example, no longer show warnings. Nothing is
  added to Windows.
- A new icon, and your system's own dialogs for saving files.
- Fixed: a signature field that was already signed was offered again for signing.
- Fixed: Word documents that don't state a page size came out as very narrow pages.

## 2.0.1 (16 December 2026)

- **Simpler Save and Sign dialogs**: the options are a plain list, and each one shows what
  it's set to. Signing starts with the certificate and the stamp; the password, file size,
  page numbers and the rest are under **More options**. **Don't sign** goes back to saving
  without a signature.
- If something is missing, PDF Tool opens the right option and puts the cursor on what to
  change.

## 2.0.0 (16 December 2026)

- **A new look** for the main screen, the dialogs, the icon and the Windows installer. Each
  file you add gets its own coloured divider, and there's a light and a dark mode.
- **Fill in forms** in the preview: type in fields, tick boxes and choose from lists. They
  can still be edited in the PDF you save, and filling in a signed PDF keeps its signatures.
- **Empty signature fields are offered** also when you merge, reorder or rotate pages, and
  the preview shows **Sign here** on them.
- Fixed: merging, splitting or reordering the pages of a form left its fields broken, and a
  certification made on such a PDF could show as invalid.

## 1.7.2 (14 December 2026)

- **A copy installed in Program Files can be updated**: setup installs the new version for
  your account and removes the old copy, asking for permission once.
- Choosing a folder you can't change says so, instead of failing with "access denied".
- The uninstaller asks for administrator permission when its folder needs it, and no longer
  leaves itself behind.

## 1.7.1 (5 December 2026)

- Security: web content embedded in a Word document is never loaded or run, and PDF Tool
  runs only its own code.
- Security: only the windows PDF Tool opens itself can use your certificates. Other programs
  on the computer, and other people signed in to it, can't ask PDF Tool to sign.

## 1.7.0 (5 December 2026)

- **Word documents become PDF pages.** PDF Tool converts a `.docx` file by itself, with
  fonts that match Word's, so it needs no Word or LibreOffice. On Windows, if Word or
  LibreOffice is installed, it's used for an exact layout, which also lets you add `.doc`,
  `.odt` and `.rtf` files.
- **Keep a PDF under a maximum size** when saving or splitting, for upload portals with a
  limit, with the best quality that fits.
- **A package for macOS and Linux**, started with a double-click (it still needed Python).
- Fixed: the text on the installer's first page was cut off.

## 1.6.0 (4 December 2026)

- **Password-protected PDFs open**, and their pages can be edited as they are. PDFs that
  restrict changes ask for their permissions password; without it, their pages are added as
  images, as before.
- **Save and Split can protect the PDF with a password.** A PDF saved from a protected one
  keeps its password, unless you change or remove it.
- Signing a password-protected PDF keeps its password and the signatures already in it.

## 1.5.0 (4 December 2026)

- **Spanish (Spain) and Portuguese (Brazil)**, as well as English. PDF Tool follows the
  system's language, or choose another under **Language**. Dates and numbers follow it too.
- The stamp has a language of its own, and the Windows installer follows Windows' language.

## 1.4.0 (4 December 2026)

- **Long-term validation**: what's needed to check the signature, such as its certificates
  and proof that they weren't revoked, goes into the PDF, so it can be checked years later.
- **A Signatures panel** that checks the signatures in a PDF, and can save the version a
  signature covered.
- **Signature fields for others** to sign, and **certifying** a document with the first
  signature.
- **Your handwritten signature or a logo** on the stamp, from a picture or drawn.
- A warning, with Undo, before you change the pages of a signed PDF.

## 1.3.0 (3 December 2026)

- **Trusted timestamps** on signatures, from a timestamp server (Sectigo's qualified one
  unless you choose another).
- **Empty signature fields** in a PDF can be signed: the stamp fills the field's box.
- **The certificate is checked online before signing.** A revoked one can't sign.

## 1.2.0 (3 December 2026)

- **Several signatures on one PDF**: signing adds to the file instead of rewriting it, so
  the signatures already in it stay valid.
- **The stamp goes where you choose**, at any size, and you tick what it shows: name,
  DNI/NIE, date, time, reason, location and the certificate's issuer. PDF Tool remembers it
  for next time.

## 1.1.0 (3 December 2026)

- **Digital signatures** with certificates installed in Windows, an ID card such as the
  Spanish DNIe in a card reader, or a `.pfx`/`.p12` certificate file, with a visible stamp
  on the page. The PDF stays in PDF Tool: only a fingerprint of it goes to PDF Tool's
  own signing helper on your computer.

## 1.0.0

- **The first version**: merge PDFs, reorder, rotate, duplicate and delete pages, turn
  images into pages, split a PDF or save the pages you pick, add blank pages and page
  numbers, and turn pages into images, with undo and keyboard shortcuts. It came with an
  installer for Windows and opened in your web browser. Password-protected PDFs were added
  as images.
