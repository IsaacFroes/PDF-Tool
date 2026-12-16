"""Check that a PDF Tool that was just built starts and opens files.

    python packaging/check.py PROGRAM PICTURE.png

It starts PROGRAM with a PDF, an image and a Word document made here, looks at what its
window shows, saves a picture of it, and closes it. .github/workflows/packages.yml runs
this for macOS and Linux. Needs: pip install websocket-client
"""
import base64
import io
import json
import os
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
import zlib

import websocket

PORT = 9447

# The pages with their picture drawn, each one's width for a height of 100, and the colour
# in the middle of the image's; whether signing answers as it should here; whether the page
# was kept from the network, and from the program's other files.
LOOK = """(async () => ({
  pages: document.querySelectorAll('.card.loaded').length,
  shapes: [...document.querySelectorAll('.card .sheet')].map((e) => Math.round((e.clientWidth / e.clientHeight) * 100)),
  colour: [...document.querySelectorAll('.card.loaded .sheet img')].slice(1, 2).map((img) => {
    const canvas = new OffscreenCanvas(1, 1).getContext('2d');
    canvas.drawImage(img, img.naturalWidth / 2, img.naturalHeight / 2, 1, 1, 0, 0, 1, 1);
    return [...canvas.getImageData(0, 0, 1, 1).data].map((v) => Math.round(v / 16)).join(' ');
  })[0],
  files: [...document.querySelectorAll('#file-list .name')].map((e) => e.textContent),
  messages: [...document.querySelectorAll('.toast-msg')].map((e) => e.textContent),
  signing: await fetch('/__pdftool_sign/certs', { method: 'POST', body: 'lang=en' }).then((r) => r.status),
  network: await fetch('https://example.com').then(() => 'reached', () => 'blocked'),
  outside: await fetch('/%2e%2e/main.js').then((r) => r.status),
  node: typeof process + ' ' + typeof require,
}))()"""


def make_pdf():
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F 5 0 R >> >> >>",
        b"<< /Length 42 >>\nstream\nBT /F 40 Tf 60 700 Td (A PDF page) Tj ET  \nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out, places = b"%PDF-1.7\n", []
    for number, body in enumerate(objects, 1):
        places.append(len(out))
        out += b"%d 0 obj\n%s\nendobj\n" % (number, body)
    table = b"".join(b"%010d 00000 n \n" % place for place in places)
    return out + b"xref\n0 6\n0000000000 65535 f \n%strailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (table, len(out))


def make_png():
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    rows = b"".join(b"\0" + b"\x36\x69\xc9" * 300 for _ in range(400))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 300, 400, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b"")


def make_docx():
    office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    package = "http://schemas.openxmlformats.org/package/2006"
    word = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", f'<Types xmlns="{package}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="{word}"/></Types>')
        z.writestr("_rels/.rels", f'<Relationships xmlns="{package}/relationships"><Relationship Id="r1" Type="{office}/officeDocument" Target="word/document.xml"/></Relationships>')
        z.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>A Word document</w:t></w:r></w:p></w:body></w:document>')
    return data.getvalue()


def ask(socket, method, **params):
    socket.send(json.dumps({"id": 1, "method": method, "params": params}))
    while True:
        message = json.loads(socket.recv())
        if message.get("id") == 1:
            return message["result"]


def find_window():
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json", timeout=2) as reply:
            return next((t for t in json.load(reply) if t["type"] == "page" and t["url"].startswith("app://")), None)
    except OSError:
        return None


def main():
    program, picture = sys.argv[1:]
    folder = tempfile.mkdtemp(prefix="pdftool-check-")
    files = []
    for name, data in (("a page.pdf", make_pdf()), ("imagen ñ.png", make_png()), ("word.docx", make_docx())):
        files.append(os.path.join(folder, name))
        with open(files[-1], "wb") as f:
            f.write(data)
    process = subprocess.Popen([program, f"--user-data-dir={folder}/settings", f"--remote-debugging-port={PORT}", *files])
    look, started = {}, time.time()
    try:
        end = time.time() + 90
        while not (window := find_window()):
            if process.poll() is not None or time.time() > end:
                sys.exit(f"No window (exit code {process.poll()}).")
            time.sleep(0.2)
        socket = websocket.create_connection(window["webSocketDebuggerUrl"], timeout=60, suppress_origin=True)
        while time.time() < end:
            look = ask(socket, "Runtime.evaluate", expression=LOOK, awaitPromise=True, returnByValue=True)["result"].get("value") or {}
            if look.get("pages") == 3:
                break
            time.sleep(0.5)
        print(f"Looked after {time.time() - started:.1f} s")
        time.sleep(1)
        with open(picture, "wb") as f:
            f.write(base64.b64decode(ask(socket, "Page.captureScreenshot", format="png")["data"]))
    finally:
        process.kill()  # asked to quit, it would ask about the pages that weren't saved
        process.wait(20)
    print(json.dumps(look, ensure_ascii=True, indent=2))
    expected = {"pages": 3, "shapes": [71, 71, 71], "colour": "3 7 13 16", "signing": 200 if os.name == "nt" else 501, "network": "blocked", "outside": 404, "node": "undefined undefined"}
    wrong = {key: look.get(key) for key, value in expected.items() if look.get(key) != value}
    if wrong:
        sys.exit(f"Not as expected: {wrong}")
    print("PDF Tool starts and opens files.")


if __name__ == "__main__":
    main()
