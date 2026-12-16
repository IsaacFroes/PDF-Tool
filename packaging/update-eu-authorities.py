"""Update packaging/eu-authorities.txt: the authorities on the EU Trusted Lists.

    python packaging/update-eu-authorities.py

Windows doesn't know every authority that the European Union's countries have approved
(eIDAS), such as the one behind the Spanish DNIe. PDF Tool trusts these too when it checks
a signature; it doesn't add them to Windows. Run this before a release. Needs:
pip install lxml signxml cryptography

The European Commission publishes a list of the countries' lists, with the certificates
each one is signed with. Every list is used only if its signature is good, so it doesn't
matter how it got here. The list of lists itself has to be signed with one of SIGNERS, which
the EU prints in its Official Journal. From each list, this takes the services that are
approved ("granted") now and issue certificates for signatures or seals (CA/QC) or
timestamps (TSA/QTST).
"""
import base64
import collections
import concurrent.futures
import datetime
import hashlib
import ssl
import sys
import urllib.request
from pathlib import Path

from cryptography import x509
from lxml import etree
from signxml import XMLVerifier
from signxml.verifier import SignatureConfiguration

LISTS = "https://ec.europa.eu/tools/lotl/eu-lotl.xml"
OUTPUT = Path(__file__).resolve().parent / "eu-authorities.txt"
T = "{http://uri.etsi.org/02231/v2#}"
X = "{http://uri.etsi.org/02231/v2/additionaltypes#}"
NOW = datetime.datetime.now(datetime.timezone.utc)

# SHA-256 of the certificates the list of lists may be signed with, all six compared with
# https://eur-lex.europa.eu/eli/C/2026/1944/oj on 2026-12-16. If the EU changes them, the
# script stops: compare the new ones with the notice the list names then, not just with the list.
SIGNERS = {
    "d2064fdd70f6982dcc516b86d9d5c56aea939417c624b2e478c0b29de54f8474",
    "e0a620fbb6747362bb933ac44169d676a553444716cf5f31605f12a22b8396b1",
    "c0641c4f7d56c431b1c924742db7fce9c1eef7d7fd212113a2768486b3abcdc5",
    "df7e29360c34b2b8d6d5f40325c1d4d12c9922cecd33b7407674a74b2b3ca1e5",
    "b63d416744e7098bf9ec2caa596a93bc2468e37f8284ba65ecc061711bcbaa18",
    "236103f03a8031ae8f47f9059bf8de38564cdbfebedde4a597d50f8980aa653b",
}


def download(url, check_server):
    context = ssl.create_default_context()
    if not check_server:  # some countries' servers aren't set up well; the list's signature is what counts
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
    request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 PDF Tool"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=90, context=context) as reply:
                return reply.read()
        except OSError as err:
            problem = err
    raise problem


def verified(data, signers):
    """The list in data, if one of signers (DER certificates) signed it and it's still current."""
    parser = etree.XMLParser(resolve_entities=False, no_network=True, huge_tree=True)
    problem = ValueError("no certificate to check it with")
    for der in signers:
        try:
            result = XMLVerifier().verify(
                etree.fromstring(data, parser),
                x509_cert=x509.load_der_x509_certificate(der),
                expect_config=SignatureConfiguration(expect_references=False),
            )
        except Exception as err:  # another of its certificates may be the one
            problem = err
            continue
        for part in result if isinstance(result, list) else [result]:
            if part.signed_xml is not None and part.signed_xml.tag == f"{T}TrustServiceStatusList":
                until = part.signed_xml.findtext(f".//{T}NextUpdate/{T}dateTime")
                if until and datetime.datetime.fromisoformat(until.replace("Z", "+00:00")) < NOW:
                    raise ValueError(f"it was only good until {until}")
                return part.signed_xml  # only what the signature covers
        problem = ValueError("its signature doesn't cover the list")
    raise problem


def certificates(element):
    return [base64.b64decode(c.text) for c in element.iter(f"{T}X509Certificate")]


def pointers(lists):
    """Where each country's list is, and what it's signed with: {country: (address, certificates)}."""
    found = {}
    for pointer in lists.iter(f"{T}OtherTSLPointer"):
        country = next((e.text for e in pointer.iter(f"{T}SchemeTerritory")), None)
        kind = next((e.text for e in pointer.iter(f"{X}MimeType")), "")
        if country and "xml" in kind:
            found[country] = (pointer.findtext(f"{T}TSLLocation").strip(), certificates(pointer))
    return found


def approved(country_list):
    """The certificates of a list's services that PDF Tool trusts: {DER: kind}."""
    found = {}
    for service in country_list.iter(f"{T}TSPService"):
        info = service.find(f"{T}ServiceInformation")
        kind = info.findtext(f"{T}ServiceTypeIdentifier").rsplit("/Svctype/")[-1]
        if kind not in ("CA/QC", "TSA/QTST") or not info.findtext(f"{T}ServiceStatus").endswith("/granted"):
            continue
        uses = [e.text.rsplit("/")[-1] for e in info.findall(f".//{T}AdditionalServiceInformation/{T}URI")]
        uses = [use for use in uses if use.startswith("For")]
        if kind == "CA/QC" and uses and not {"ForeSignatures", "ForeSeals"} & set(uses):
            continue  # only for websites
        for der in certificates(info.find(f"{T}ServiceDigitalIdentity")):
            try:
                if x509.load_der_x509_certificate(der).not_valid_after_utc > NOW:
                    if found.get(der) != "CA/QC":  # approved for both: the one that counts for both
                        found[der] = kind
            except ValueError as err:
                print("   a certificate that can't be read:", err)
    return found


def list_of_lists(data):
    parser = etree.XMLParser(resolve_entities=False, no_network=True, huge_tree=True)
    named = pointers(etree.fromstring(data, parser))["EU"][1]
    return verified(data, [der for der in named if hashlib.sha256(der).hexdigest() in SIGNERS])


def main():
    lists = list_of_lists(download(LISTS, check_server=True))
    countries = {c: p for c, p in pointers(lists).items() if c != "EU"}
    lines, failed = {}, []
    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        loads = {c: pool.submit(download, url, False) for c, (url, _) in countries.items()}
        for country in sorted(countries):
            try:
                found = approved(verified(loads[country].result(), countries[country][1]))
            except Exception as err:
                failed.append(country)
                print(f"{country}: NOT USED: {type(err).__name__}: {str(err)[:150]}")
                continue
            print(f"{country}: {dict(collections.Counter(found.values()))}")
            for der, kind in found.items():
                lines.setdefault(der, f"{country} {kind} {base64.b64encode(der).decode()}")
    if len(failed) > 4:
        sys.exit(f"Too many lists couldn't be used ({', '.join(failed)}): {OUTPUT.name} is left as it was.")
    header = [
        "# The authorities on the EU Trusted Lists, from update-eu-authorities.py. Don't edit.",
        f"# date {NOW:%Y-%m-%d}",
    ]
    if failed:
        header.append(f"# without {' '.join(failed)}")
    OUTPUT.write_text("\n".join(header + sorted(lines.values())) + "\n", encoding="ascii", newline="\n")
    print(f"{len(lines)} authorities, {OUTPUT.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
