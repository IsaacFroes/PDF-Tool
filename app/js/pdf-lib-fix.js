// pdf-lib reads the escaped characters of a PDF's names only when written with
// capitals (#C3, not #c3), which breaks names such as the ones some programs
// give to a ticked checkbox ("Sí"). Imported before any PDF is read.

import { PDFName } from '../vendor/pdf-lib.esm.min.js';

const { of } = PDFName;
PDFName.of = (name) => of(name.replace(/#[\da-fA-F]{2}/g, (code) => code.toUpperCase()));
