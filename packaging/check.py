"""Check that a PDF Tool that was just built starts and opens files.

    python packaging/check.py PROGRAM PICTURE.png

It starts PROGRAM with a PDF, an image and a Word document made here, looks at what its
window shows, signs with certificate files made here (for a made-up authority), saves a
picture of the window, and closes it. On macOS one of the files is exported again from a
keychain, and on Linux from an NSS database (as Firefox keeps certificates; needs pk12util,
from libnss3-tools), to sign with files as people get theirs. .github/workflows/packages.yml
runs this for macOS and Linux. Needs: pip install websocket-client cryptography
"""
import base64
import hashlib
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


# Signing with certificate files: reading them, signing a digest, asking about revocation
# (the made-up authority isn't trusted, so the answer is "unknown"), a wrong password.
SIGN = """(async (files, digest) => {
  const call = (action, fields) => fetch(`/__pdftool_sign/${action}`, { method: 'POST', body: new URLSearchParams({ ...fields, lang: 'en' }) })
    .then(async (r) => ({ status: r.status, ...(await r.json()) }));
  const out = {};
  for (const [kind, { pfx, password }] of Object.entries(files)) {
    out[kind] = { inspect: await call('inspect', { pfx, password }), sign: await call('sign', { pfx, password, digest }) };
  }
  out.check = await call('check', files.aes);
  out.wrong = (await call('inspect', { pfx: files.aes.pfx, password: 'wrong' })).code;
  return out;
})"""
PASSWORD = "check ñ"
EXPORT_PASSWORD = "check-export"  # macOS's security tool takes only plain ones


def make_certificate_files():
    """A made-up authority and a person it certifies, in .pfx files encrypted with AES and 3DES, and
    one to export again with a plain password: ({kind: {pfx, password}}, the one to export, certificate)."""
    import datetime
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.hazmat.primitives.serialization import pkcs12
    from cryptography.x509.oid import NameOID

    now = datetime.datetime.now(datetime.timezone.utc)

    def certificate(subject, key, issuer, issuer_key, ca):
        return (x509.CertificateBuilder().subject_name(subject).issuer_name(issuer).public_key(key.public_key())
                .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(days=1))
                .not_valid_after(now + datetime.timedelta(days=30)).add_extension(x509.BasicConstraints(ca=ca, path_length=None), critical=True)
                .sign(issuer_key, hashes.SHA256()))

    name = lambda cn: x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, cn)])
    authority_key, key = (rsa.generate_private_key(public_exponent=65537, key_size=2048) for _ in range(2))
    authority = certificate(name("PDF Tool Check Authority"), authority_key, name("PDF Tool Check Authority"), authority_key, True)
    person = certificate(name("Check Person"), key, authority.subject, authority_key, False)
    triple_des = lambda password: (serialization.PrivateFormat.PKCS12.encryption_builder().kdf_rounds(2048)
                                   .key_cert_algorithm(pkcs12.PBES.PBESv1SHA1And3KeyTripleDESCBC).hmac_hash(hashes.SHA1()).build(password.encode()))
    files = {
        "aes": pkcs12.serialize_key_and_certificates(b"check", key, person, [authority], serialization.BestAvailableEncryption(PASSWORD.encode())),
        "3des": pkcs12.serialize_key_and_certificates(b"check", key, person, [authority], triple_des(PASSWORD)),
    }
    to_export = pkcs12.serialize_key_and_certificates(b"check", key, person, [authority], triple_des(EXPORT_PASSWORD))
    return {kind: {"pfx": base64.b64encode(data).decode(), "password": PASSWORD} for kind, data in files.items()}, to_export, person


def exported_again(data, folder):
    """The certificate file imported into the system's own store and exported from it: a
    keychain of its own on macOS, an NSS database on Linux. (kind, base64), or None elsewhere."""
    run = lambda *args: subprocess.run(args, check=True, capture_output=True, timeout=60)
    source, exported = os.path.join(folder, "check.p12"), os.path.join(folder, "exported.p12")
    with open(source, "wb") as f:
        f.write(data)
    if sys.platform == "darwin":
        keychain, secret = os.path.join(folder, "check.keychain-db"), "check"
        run("security", "create-keychain", "-p", secret, keychain)
        try:
            run("security", "unlock-keychain", "-p", secret, keychain)
            run("security", "import", source, "-k", keychain, "-P", EXPORT_PASSWORD, "-A")
            run("security", "set-key-partition-list", "-S", "apple-tool:,apple:", "-s", "-k", secret, keychain)
            run("security", "export", "-k", keychain, "-t", "identities", "-f", "pkcs12", "-P", EXPORT_PASSWORD, "-o", exported)
        finally:
            subprocess.run(["security", "delete-keychain", keychain], capture_output=True, timeout=60)
        kind = "keychain"
    elif sys.platform.startswith("linux"):
        database = "sql:" + os.path.join(folder, "nss")
        os.makedirs(database[4:])
        run("certutil", "-N", "-d", database, "--empty-password")  # NSS's certutil
        run("pk12util", "-i", source, "-d", database, "-W", EXPORT_PASSWORD, "-K", "")
        run("pk12util", "-o", exported, "-n", "check", "-d", database, "-W", EXPORT_PASSWORD, "-K", "")
        kind = "nss"
    else:
        return None
    with open(exported, "rb") as f:
        return kind, {"pfx": base64.b64encode(f.read()).decode(), "password": EXPORT_PASSWORD}


def der(data, pos):
    """The DER element at pos: (tag, where it starts, where its content starts, where it ends)."""
    tag, length, start = data[pos], data[pos + 1], pos + 2
    if length & 0x80:
        count = length & 0x7F
        length, start = int.from_bytes(data[start:start + count], "big"), start + count
    return tag, pos, start, start + length


def inside(data, element):
    out, pos = [], element[2]
    while pos < element[3]:
        out.append(der(data, pos))
        pos = out[-1][3]
    return out


def signs(cms, digest, person):
    """Whether cms is person's signature of digest: its messageDigest attribute, and the signature over its attributes."""
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import padding

    try:
        info = inside(cms, der(cms, 0))  # contentType, [0] content
        signed_data = inside(cms, inside(cms, info[1])[0])  # ..., signerInfos
        signer = inside(cms, inside(cms, signed_data[-1])[0])  # version, sid, digestAlgorithm, [0] attributes, signatureAlgorithm, signature
        attributes = next(e for e in signer if e[0] == 0xA0)
        signature = next(e for e in signer if e[0] == 0x04)
        signed = b"\x31" + cms[attributes[1] + 1:attributes[3]]  # signed as a SET
        if bytes.fromhex("06092a864886f70d0109043122" "0420") + digest not in signed:  # messageDigest
            return False
        person.public_key().verify(cms[signature[2]:signature[3]], signed, padding.PKCS1v15(), hashes.SHA256())
        return True
    except Exception:
        return False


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
    certificate_files, to_export, person = make_certificate_files()
    try:
        again = exported_again(to_export, folder)
    except subprocess.CalledProcessError as failed:
        sys.exit(f"Exporting the certificate file again failed: {' '.join(failed.cmd[:2])}: {failed.stderr.decode(errors='replace').strip()}")
    if again:
        certificate_files[again[0]] = again[1]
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
        digest = hashlib.sha256(b"A document to sign").digest()
        expression = f"{SIGN}({json.dumps(certificate_files)}, {json.dumps(digest.hex())})"
        answers = ask(socket, "Runtime.evaluate", expression=expression, awaitPromise=True, returnByValue=True)["result"].get("value") or {}
        look["signed"] = all(
            answers.get(kind, {}).get("inspect", {}).get("certificate", {}).get("name") == "Check Person"
            and signs(base64.b64decode(answers[kind]["sign"].get("cms", "")), digest, person) for kind in certificate_files)
        look["certificate files"] = sorted(certificate_files)
        look["revocation"] = answers.get("check", {}).get("revocation")
        look["wrong password"] = answers.get("wrong")
        if not look["signed"]:
            print(json.dumps(answers, ensure_ascii=True)[:2000])
        time.sleep(1)
        with open(picture, "wb") as f:
            f.write(base64.b64decode(ask(socket, "Page.captureScreenshot", format="png")["data"]))
    finally:
        process.kill()  # asked to quit, it would ask about the pages that weren't saved
        process.wait(20)
    print(json.dumps(look, ensure_ascii=True, indent=2))
    expected = {"pages": 3, "shapes": [71, 71, 71], "colour": "3 7 13 16", "signing": 200, "signed": True, "certificate files": sorted(["aes", "3des", *{"darwin": ["keychain"], "linux": ["nss"]}.get(sys.platform, [])]), "revocation": "unknown", "wrong password": "password", "network": "blocked", "outside": 404, "node": "undefined undefined"}
    wrong = {key: look.get(key) for key, value in expected.items() if look.get(key) != value}
    if wrong:
        sys.exit(f"Not as expected: {wrong}")
    print("PDF Tool starts and opens files.")


if __name__ == "__main__":
    main()
