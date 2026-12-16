// Light or dark, as chosen in PDF Tool (Appearance), before the page is drawn,
// so it never flashes in the other one. Without a choice the system's applies.
try {
  const theme = localStorage.getItem('pdftool.theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch {
  /* storage unavailable: the system's appearance applies */
}
