// Digital signatures for PDF Tool.
//
// The web app prepares the PDF and sends only the SHA-256 digest of the bytes
// to be signed. This file finds the person's certificates (the ones installed
// in Windows, including those on a smart card such as the Spanish DNIe, or a
// .pfx/.p12 file) and returns a detached CMS signature (PAdES, ETSI.CAdES.detached)
// over that digest. Windows itself asks for the card's PIN. It can add a trusted
// timestamp from a timestamp authority (PAdES baseline B-T), and check online
// whether a certificate has been revoked.
//
// It is compiled into PDF Tool.exe (see launcher.cs) and, when running from
// source, loaded by server.py through PowerShell. Both call SigningService.Handle.
// Written for the C# 5 compiler that ships with Windows (no newer syntax).

using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.Pkcs;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace PdfToolSigning
{
    public static class SigningService
    {
        static readonly object SignLock = new object();

        /// <summary>
        /// Answer a request from the web app. action is "certs", "inspect", "check" or "sign";
        /// body holds form-encoded fields. Returns the HTTP status; json gets the reply.
        /// </summary>
        public static int Handle(string action, string body, out string json)
        {
            try
            {
                Dictionary<string, string> form = ParseForm(body ?? "");
                if (action == "certs")
                {
                    json = "{\"certificates\":" + ListCertificates() + "}";
                    return 200;
                }
                if (action == "inspect")
                {
                    using (var file = CertificateFile.Open(Field(form, "pfx"), Field(form, "password")))
                        json = "{\"certificate\":" + Describe(file.Certificate, "file") + "}";
                    return 200;
                }
                if (action == "check")
                {
                    json = CheckCertificate(form);
                    return 200;
                }
                if (action == "sign")
                {
                    byte[] digest = FromHex(Field(form, "digest"));
                    if (digest == null || digest.Length != 32) throw new SigningException("request", "The document digest is missing or invalid.");
                    byte[] cms;
                    string timestampError;
                    lock (SignLock) cms = Sign(form, digest, out timestampError);
                    json = "{\"cms\":" + Json(Convert.ToBase64String(cms))
                        + (timestampError != null ? ",\"timestampError\":" + Json(timestampError) : "") + "}";
                    return 200;
                }
                json = Error("request", "Unknown signing request.");
                return 404;
            }
            catch (SigningException ex)
            {
                json = Error(ex.Code, ex.Message);
                return 400;
            }
            catch (Exception ex)
            {
                var known = Explain(ex);
                json = known != null ? Error(known.Code, known.Message) : Error("failed", ex.Message);
                return known != null ? 400 : 500;
            }
        }

        // ---- Listing certificates ----

        static string ListCertificates()
        {
            var items = new List<string>();
            using (var store = new X509Store(StoreName.My, StoreLocation.CurrentUser))
            {
                store.Open(OpenFlags.ReadOnly | OpenFlags.OpenExistingOnly);
                foreach (X509Certificate2 cert in store.Certificates)
                {
                    // Reads stored properties only: the card itself isn't touched until signing.
                    if (!cert.HasPrivateKey || !UsableForSigning(cert)) continue;
                    string provider = KeyProvider(cert);
                    if (provider != null && provider.IndexOf("Passport", StringComparison.OrdinalIgnoreCase) >= 0) continue; // Windows Hello device keys
                    items.Add(Describe(cert, IsCardProvider(provider) ? "card" : "software"));
                }
            }
            return "[" + string.Join(",", items) + "]";
        }

        static readonly HashSet<string> SigningUsages = new HashSet<string>
        {
            "1.3.6.1.5.5.7.3.2",       // client authentication (FNMT and most personal certificates)
            "1.3.6.1.5.5.7.3.4",       // e-mail protection
            "1.3.6.1.5.5.7.3.36",      // document signing
            "1.3.6.1.4.1.311.10.3.12", // Microsoft document signing
            "1.2.840.113583.1.1.5",    // Adobe Authentic Documents Trust
            "2.5.29.37.0",             // any purpose
        };

        /// Personal certificates that can sign: not CA certificates, web-server or code-signing
        /// certificates, or the self-signed ones that apps and devices create for themselves.
        static bool UsableForSigning(X509Certificate2 cert)
        {
            string keyAlg = cert.PublicKey.Oid.Value;
            if (keyAlg != RsaKeyOid && keyAlg != EcKeyOid) return false;
            if (IsSelfIssued(cert)) return false;
            foreach (X509Extension ext in cert.Extensions)
            {
                var usage = ext as X509KeyUsageExtension;
                if (usage != null && (usage.KeyUsages & (X509KeyUsageFlags.DigitalSignature | X509KeyUsageFlags.NonRepudiation)) == 0) return false;
                var basic = ext as X509BasicConstraintsExtension;
                if (basic != null && basic.CertificateAuthority) return false;
                var enhanced = ext as X509EnhancedKeyUsageExtension;
                if (enhanced != null)
                {
                    bool ok = false;
                    foreach (Oid oid in enhanced.EnhancedKeyUsages) ok |= SigningUsages.Contains(oid.Value);
                    if (!ok) return false;
                }
            }
            return !cert.Issuer.StartsWith("CN=MS-Organization-", StringComparison.OrdinalIgnoreCase);
        }

        static string Describe(X509Certificate2 cert, string kind)
        {
            string issuer = cert.GetNameInfo(X509NameType.SimpleName, true);
            if (issuer.StartsWith("AC DNIE", StringComparison.OrdinalIgnoreCase)) kind = "dnie";
            string purpose = "any";
            foreach (X509Extension ext in cert.Extensions)
            {
                var usage = ext as X509KeyUsageExtension;
                if (usage == null) continue;
                purpose = (usage.KeyUsages & X509KeyUsageFlags.NonRepudiation) != 0 ? "signing" : "authentication";
            }
            var sb = new StringBuilder("{");
            sb.Append("\"id\":").Append(Json(cert.Thumbprint));
            sb.Append(",\"name\":").Append(Json(DisplayName(cert)));
            sb.Append(",\"subject\":").Append(Json(cert.Subject));
            sb.Append(",\"serialNumber\":").Append(Json(SubjectSerialNumber(cert)));
            sb.Append(",\"issuer\":").Append(Json(issuer));
            sb.Append(",\"notBefore\":").Append(Json(cert.NotBefore.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture)));
            sb.Append(",\"notAfter\":").Append(Json(cert.NotAfter.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture)));
            sb.Append(",\"kind\":").Append(Json(kind));
            sb.Append(",\"purpose\":").Append(Json(purpose));
            return sb.Append('}').ToString();
        }

        /// The holder's name as shown on the certificate, without the DNIe's "(FIRMA)" or "(AUTENTICACION)" tag.
        static string DisplayName(X509Certificate2 cert)
        {
            string name = cert.GetNameInfo(X509NameType.SimpleName, false);
            if (string.IsNullOrEmpty(name)) name = cert.Subject;
            name = Regex.Replace(name, @"\s*\((FIRMA|AUTENTICACI[O\u00D3]N|SIGNATURE|AUTHENTICATION)\)\s*$", "", RegexOptions.IgnoreCase);
            return name.Trim();
        }

        /// The subject's serialNumber attribute (OID 2.5.4.5): on Spanish certificates the
        /// holder's DNI or NIE, usually written as "IDCES-12345678Z". Empty when there is none.
        static string SubjectSerialNumber(X509Certificate2 cert)
        {
            byte[] raw = cert.SubjectName.RawData;
            try
            {
                byte tag;
                int start, length;
                Der.Read(raw, 0, out tag, out start, out length); // Name: SEQUENCE OF RelativeDistinguishedName
                for (int rdn = start; rdn < start + length; )
                {
                    int setStart, setLength;
                    int nextRdn = Der.Read(raw, rdn, out tag, out setStart, out setLength); // SET OF AttributeTypeAndValue
                    for (int atv = setStart; atv < setStart + setLength; )
                    {
                        int atvStart, atvLength, oidStart, oidLength, valueStart, valueLength;
                        int nextAtv = Der.Read(raw, atv, out tag, out atvStart, out atvLength);
                        int valuePos = Der.Read(raw, atvStart, out tag, out oidStart, out oidLength);
                        bool serialNumber = tag == 0x06 && oidLength == 3
                            && raw[oidStart] == 0x55 && raw[oidStart + 1] == 0x04 && raw[oidStart + 2] == 0x05;
                        if (serialNumber)
                        {
                            Der.Read(raw, valuePos, out tag, out valueStart, out valueLength);
                            return Encoding.UTF8.GetString(raw, valueStart, valueLength).Trim();
                        }
                        atv = nextAtv;
                    }
                    rdn = nextRdn;
                }
            }
            catch (FormatException)
            {
            }
            return "";
        }

        static string KeyProvider(X509Certificate2 cert)
        {
            int size = 0;
            if (!CertGetCertificateContextProperty(cert.Handle, CertKeyProvInfoPropId, IntPtr.Zero, ref size) || size <= 0) return null;
            IntPtr buffer = Marshal.AllocHGlobal(size);
            try
            {
                if (!CertGetCertificateContextProperty(cert.Handle, CertKeyProvInfoPropId, buffer, ref size)) return null;
                // CRYPT_KEY_PROV_INFO starts with the container name, then the provider name.
                return Marshal.PtrToStringUni(Marshal.ReadIntPtr(buffer, IntPtr.Size));
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
                GC.KeepAlive(cert);
            }
        }

        /// Smart cards and USB tokens: the Microsoft smart card providers (which the DNIe uses)
        /// and any third-party provider. Microsoft's software and TPM providers aren't cards.
        static bool IsCardProvider(string provider)
        {
            if (string.IsNullOrEmpty(provider)) return false;
            return provider.IndexOf("Smart Card", StringComparison.OrdinalIgnoreCase) >= 0
                || !provider.StartsWith("Microsoft", StringComparison.OrdinalIgnoreCase);
        }

        // ---- Signing ----

        /// Sign the digest. With a "tsa" address, also get the signature timestamped; if
        /// that fails, the signature comes back without it and timestampError says why.
        static byte[] Sign(Dictionary<string, string> form, byte[] digest, out string timestampError)
        {
            string tsa = Field(form, "tsa");
            string pfx = Field(form, "pfx");
            if (pfx != null)
            {
                using (var file = CertificateFile.Open(pfx, Field(form, "password")))
                {
                    X509Certificate2 cert = file.Certificate;
                    return SignWith(cert, file.Others, digest, false, tsa, out timestampError, (hash, ec, hwnd) => SignHashInMemory(cert, hash, ec));
                }
            }

            using (var store = new X509Store(StoreName.My, StoreLocation.CurrentUser))
            {
                store.Open(OpenFlags.ReadOnly | OpenFlags.OpenExistingOnly);
                X509Certificate2 cert = FindInStore(store, Field(form, "cert"));
                if (!cert.HasPrivateKey)
                    throw new SigningException("not-found", "That certificate is no longer installed. If it's on a card, insert the card and try again.");
                return SignWith(cert, new X509Certificate2Collection(), digest, IsCardProvider(KeyProvider(cert)), tsa, out timestampError,
                    (hash, ec, hwnd) => SignHash(cert, hash, ec, hwnd));
            }
        }

        static X509Certificate2 FindInStore(X509Store store, string id)
        {
            if (string.IsNullOrEmpty(id)) throw new SigningException("request", "No certificate was chosen.");
            X509Certificate2Collection found = store.Certificates.Find(X509FindType.FindByThumbprint, id, false);
            if (found.Count == 0)
                throw new SigningException("not-found", "That certificate is no longer installed. If it's on a card, insert the card and try again.");
            return found[0];
        }

        delegate byte[] HashSigner(byte[] hash, bool ec, IntPtr parentWindow);

        static byte[] SignWith(X509Certificate2 cert, X509Certificate2Collection extra, byte[] digest, bool onCard,
            string tsa, out string timestampError, HashSigner signHash)
        {
            DateTime now = DateTime.Now;
            if (now > cert.NotAfter) throw new SigningException("expired", "This certificate expired on " + cert.NotAfter.ToString("d", CultureInfo.CurrentCulture) + ".");
            if (now < cert.NotBefore) throw new SigningException("expired", "This certificate isn't valid until " + cert.NotBefore.ToString("d", CultureInfo.CurrentCulture) + ".");

            bool ec = cert.PublicKey.Oid.Value == EcKeyOid;
            byte[] signedAttributes = Cms.SignedAttributes(digest, cert);
            byte[] toSign;
            using (var sha = SHA256.Create()) toSign = sha.ComputeHash(Der.WithTag(0x31, signedAttributes));
            byte[] signature = Cms.SignatureValue(OnSigningThread(onCard, hwnd => signHash(toSign, ec, hwnd)), ec);

            // The timestamp covers the signature value, proving the signature existed at that time.
            byte[] unsignedAttributes = null;
            timestampError = null;
            if (!string.IsNullOrEmpty(tsa))
            {
                try
                {
                    byte[] imprint;
                    using (var sha = SHA256.Create()) imprint = sha.ComputeHash(signature);
                    unsignedAttributes = Cms.TimestampAttribute(Timestamp.Request(tsa, imprint));
                }
                catch (SigningException ex)
                {
                    timestampError = ex.Message;
                }
            }
            return Cms.SignedData(cert, Chain(cert, extra), signedAttributes, signature, ec, unsignedAttributes);
        }

        /// Sign on a thread of our own. For cards, show a small always-on-top window first and
        /// give it to Windows as the parent of its PIN prompt, so the prompt isn't hidden
        /// behind the browser.
        static byte[] OnSigningThread(bool showWindow, Func<IntPtr, byte[]> work)
        {
            byte[] result = null;
            Exception error = null;
            var thread = new Thread(() =>
            {
                Form window = null;
                try
                {
                    IntPtr hwnd = IntPtr.Zero;
                    if (showWindow)
                    {
                        window = new WaitingWindow();
                        window.Show();
                        Application.DoEvents();
                        hwnd = window.Handle;
                    }
                    result = work(hwnd);
                }
                catch (Exception ex)
                {
                    error = ex;
                }
                finally
                {
                    if (window != null) window.Dispose();
                }
            });
            thread.SetApartmentState(ApartmentState.STA);
            thread.IsBackground = true;
            thread.Start();
            thread.Join();
            if (error != null)
            {
                var known = Explain(error);
                if (known != null) throw known;
                throw new SigningException("failed", "Signing failed: " + error.Message);
            }
            return result;
        }

        sealed class WaitingWindow : Form
        {
            public WaitingWindow()
            {
                Text = "PDF Tool";
                TopMost = true;
                ShowIcon = false;
                MinimizeBox = false;
                MaximizeBox = false;
                ControlBox = false;
                FormBorderStyle = FormBorderStyle.FixedDialog;
                StartPosition = FormStartPosition.CenterScreen;
                AutoScaleMode = AutoScaleMode.Font;
                Font = SystemFonts.MessageBoxFont;
                ClientSize = new Size(380, 84);
                Controls.Add(new Label
                {
                    Text = "Signing with your card\u2026\nIf Windows asks for your PIN, enter it to sign the PDF.",
                    Dock = DockStyle.Fill,
                    Padding = new Padding(16, 0, 16, 0),
                    TextAlign = ContentAlignment.MiddleLeft,
                });
            }
        }

        /// Sign with a key from a certificate file. Its key lives only in memory, where .NET
        /// (not CryptAcquireCertificatePrivateKey) can reach it, and it never needs a PIN.
        static byte[] SignHashInMemory(X509Certificate2 cert, byte[] hash, bool ec)
        {
            if (ec)
            {
                using (ECDsa key = cert.GetECDsaPrivateKey()) return key.SignHash(hash);
            }
            using (RSA key = cert.GetRSAPrivateKey()) return key.SignHash(hash, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        }

        /// Sign a SHA-256 hash with the certificate's private key, through CNG when the key
        /// allows it (smart card and software keys) and the older CryptoAPI otherwise.
        static byte[] SignHash(X509Certificate2 cert, byte[] hash, bool ec, IntPtr hwnd)
        {
            if (hwnd != IntPtr.Zero)
            {
                // Parent window for PIN prompts from CryptoAPI providers.
                IntPtr parent = hwnd;
                CryptSetProvParam(IntPtr.Zero, PpClientHwnd, ref parent, 0);
            }

            IntPtr handle, hwndParam = IntPtr.Zero;
            int keySpec;
            bool callerFree;
            int flags = AcquirePreferNCrypt;
            try
            {
                if (hwnd != IntPtr.Zero)
                {
                    hwndParam = Marshal.AllocHGlobal(IntPtr.Size);
                    Marshal.WriteIntPtr(hwndParam, hwnd);
                    flags |= AcquireWindowHandle;
                }
                if (!CryptAcquireCertificatePrivateKey(cert.Handle, flags, hwndParam, out handle, out keySpec, out callerFree))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
            }
            finally
            {
                if (hwndParam != IntPtr.Zero) Marshal.FreeHGlobal(hwndParam);
                GC.KeepAlive(cert);
            }

            if (keySpec == CertNCryptKeySpec)
            {
                try
                {
                    if (hwnd != IntPtr.Zero)
                    {
                        IntPtr parent = hwnd;
                        NCryptSetProperty(handle, "HWND Handle", ref parent, IntPtr.Size, 0);
                    }
                    var signature = new byte[1024];
                    int length, status;
                    if (ec)
                    {
                        status = NCryptSignHash(handle, IntPtr.Zero, hash, hash.Length, signature, signature.Length, out length, 0);
                    }
                    else
                    {
                        var padding = new Pkcs1PaddingInfo { AlgorithmId = "SHA256" };
                        status = NCryptSignHash(handle, ref padding, hash, hash.Length, signature, signature.Length, out length, BCryptPadPkcs1);
                    }
                    if (status != 0) throw new CryptographicException(status);
                    Array.Resize(ref signature, length);
                    return signature;
                }
                finally
                {
                    if (callerFree) NCryptFreeObject(handle);
                }
            }

            // CryptoAPI provider (older cards and drivers): RSA only.
            try
            {
                if (ec) throw new SigningException("algorithm", "This certificate's key type isn't supported by its card driver.");
                IntPtr hashHandle;
                if (!CryptCreateHash(handle, CalgSha256, IntPtr.Zero, 0, out hashHandle)) throw new Win32Exception(Marshal.GetLastWin32Error());
                try
                {
                    if (!CryptSetHashParam(hashHandle, HpHashVal, hash, 0)) throw new Win32Exception(Marshal.GetLastWin32Error());
                    int length = 1024;
                    var signature = new byte[length];
                    if (!CryptSignHash(hashHandle, keySpec, null, 0, signature, ref length)) throw new Win32Exception(Marshal.GetLastWin32Error());
                    Array.Resize(ref signature, length);
                    Array.Reverse(signature); // CryptoAPI returns little-endian
                    return signature;
                }
                finally
                {
                    CryptDestroyHash(hashHandle);
                }
            }
            finally
            {
                if (callerFree) CryptReleaseContext(handle, 0);
            }
        }

        /// The certificates between the signer and its root, found offline in the PFX file
        /// and the Windows certificate stores. Validators use them to check the signer.
        static List<X509Certificate2> Chain(X509Certificate2 signer, X509Certificate2Collection extra)
        {
            var pool = new X509Certificate2Collection();
            pool.AddRange(extra);
            foreach (StoreLocation location in new[] { StoreLocation.CurrentUser, StoreLocation.LocalMachine })
            {
                foreach (StoreName name in new[] { StoreName.CertificateAuthority, StoreName.Root })
                {
                    try
                    {
                        using (var store = new X509Store(name, location))
                        {
                            store.Open(OpenFlags.ReadOnly | OpenFlags.OpenExistingOnly);
                            pool.AddRange(store.Certificates);
                        }
                    }
                    catch (CryptographicException) { }
                }
            }

            var chain = new List<X509Certificate2>();
            X509Certificate2 current = signer;
            for (int depth = 0; depth < 6 && !IsSelfIssued(current); depth++)
            {
                X509Certificate2 issuer = FindIssuer(current, pool);
                if (issuer == null || IsSelfIssued(issuer)) break; // roots come from the validator's own trust list
                chain.Add(issuer);
                current = issuer;
            }
            return chain;
        }

        static X509Certificate2 FindIssuer(X509Certificate2 cert, X509Certificate2Collection pool)
        {
            string keyId = AuthorityKeyId(cert);
            X509Certificate2 fallback = null;
            foreach (X509Certificate2 candidate in pool)
            {
                if (!SameBytes(candidate.SubjectName.RawData, cert.IssuerName.RawData)) continue;
                if (keyId == null) return candidate;
                foreach (X509Extension ext in candidate.Extensions)
                {
                    var ski = ext as X509SubjectKeyIdentifierExtension;
                    if (ski != null && string.Equals(ski.SubjectKeyIdentifier, keyId, StringComparison.OrdinalIgnoreCase)) return candidate;
                }
                if (fallback == null) fallback = candidate;
            }
            return fallback;
        }

        static string AuthorityKeyId(X509Certificate2 cert)
        {
            X509Extension ext = cert.Extensions["2.5.29.35"];
            if (ext == null) return null;
            try
            {
                byte[] raw = ext.RawData;
                int start, length;
                byte tag;
                Der.Read(raw, 0, out tag, out start, out length); // AuthorityKeyIdentifier SEQUENCE
                if (length == 0) return null;
                int keyStart, keyLength;
                Der.Read(raw, start, out tag, out keyStart, out keyLength);
                if (tag != 0x80) return null; // [0] keyIdentifier
                var sb = new StringBuilder();
                for (int i = 0; i < keyLength; i++) sb.Append(raw[keyStart + i].ToString("X2"));
                return sb.ToString();
            }
            catch (FormatException)
            {
                return null;
            }
        }

        static bool IsSelfIssued(X509Certificate2 cert)
        {
            return SameBytes(cert.SubjectName.RawData, cert.IssuerName.RawData);
        }

        static bool SameBytes(byte[] a, byte[] b)
        {
            if (a.Length != b.Length) return false;
            for (int i = 0; i < a.Length; i++) if (a[i] != b[i]) return false;
            return true;
        }

        // ---- Revocation ----

        static string CheckCertificate(Dictionary<string, string> form)
        {
            string pfx = Field(form, "pfx");
            if (pfx != null)
            {
                using (var file = CertificateFile.Open(pfx, Field(form, "password")))
                    return Revocation(file.Certificate, file.Others);
            }
            using (var store = new X509Store(StoreName.My, StoreLocation.CurrentUser))
            {
                store.Open(OpenFlags.ReadOnly | OpenFlags.OpenExistingOnly);
                return Revocation(FindInStore(store, Field(form, "cert")), new X509Certificate2Collection());
            }
        }

        /// Ask the issuers, online (OCSP or CRL, as each certificate says), whether the
        /// certificate or one of the authorities above it has been revoked. Reads only
        /// public certificates: a card isn't touched. Replies
        /// {"revocation":"good"|"revoked"|"unknown","detail":...}.
        static string Revocation(X509Certificate2 cert, X509Certificate2Collection extra)
        {
            var chain = new X509Chain();
            try
            {
                chain.ChainPolicy.RevocationMode = X509RevocationMode.Online;
                chain.ChainPolicy.RevocationFlag = X509RevocationFlag.ExcludeRoot;
                chain.ChainPolicy.UrlRetrievalTimeout = TimeSpan.FromSeconds(20);
                chain.ChainPolicy.ExtraStore.AddRange(extra);
                chain.Build(cert);

                X509ChainStatusFlags seen = X509ChainStatusFlags.NoError;
                int count = chain.ChainElements.Count;
                for (int i = 0; i < count; i++)
                {
                    X509ChainElement element = chain.ChainElements[i];
                    if (i == count - 1 && IsSelfIssued(element.Certificate)) break; // roots aren't revoked; they are trusted or not
                    foreach (X509ChainStatus status in element.ChainElementStatus)
                    {
                        if ((status.Status & X509ChainStatusFlags.Revoked) != 0)
                        {
                            return RevocationReply("revoked", i == 0
                                ? "This certificate has been revoked, so it can't be used to sign anymore."
                                : "The authority that issued this certificate (" + element.Certificate.GetNameInfo(X509NameType.SimpleName, false)
                                    + ") has been revoked, so the certificate can't be used to sign anymore.");
                        }
                        seen |= status.Status;
                    }
                }
                foreach (X509ChainStatus status in chain.ChainStatus) seen |= status.Status;

                // The likeliest cause first: Windows doesn't ask about certificates from an
                // authority it doesn't trust, and reports that as "offline".
                string unknown = null;
                if (count == 0 || !IsSelfIssued(chain.ChainElements[count - 1].Certificate) || (seen & X509ChainStatusFlags.PartialChain) != 0)
                    unknown = "The certificate of the authority that issued it couldn't be found.";
                else if ((seen & X509ChainStatusFlags.UntrustedRoot) != 0)
                    unknown = "It comes from an authority this computer doesn't trust, so its issuer can't be asked whether it has been revoked.";
                else if ((seen & X509ChainStatusFlags.OfflineRevocation) != 0)
                    unknown = "Its issuer's revocation service couldn't be reached. Check your internet connection.";
                else if ((seen & X509ChainStatusFlags.RevocationStatusUnknown) != 0)
                    unknown = "Its issuer doesn't say whether it has been revoked, or the answer couldn't be fetched.";
                return unknown == null ? RevocationReply("good", null) : RevocationReply("unknown", unknown);
            }
            finally
            {
                chain.Reset();
            }
        }

        static string RevocationReply(string result, string detail)
        {
            return "{\"revocation\":" + Json(result) + (detail != null ? ",\"detail\":" + Json(detail) : "") + "}";
        }

        // ---- Certificate files (.pfx / .p12) ----

        sealed class CertificateFile : IDisposable
        {
            public X509Certificate2 Certificate;
            public X509Certificate2Collection Others = new X509Certificate2Collection();
            X509Certificate2Collection all;

            public static CertificateFile Open(string base64, string password)
            {
                if (string.IsNullOrEmpty(base64)) throw new SigningException("request", "No certificate file was given.");
                byte[] bytes;
                try
                {
                    bytes = Convert.FromBase64String(base64);
                }
                catch (FormatException)
                {
                    throw new SigningException("request", "The certificate file couldn't be read.");
                }

                var file = new CertificateFile { all = new X509Certificate2Collection() };
                try
                {
                    try
                    {
                        // Keep the private key in memory only (.NET Framework 4.7.2 and later).
                        file.all.Import(bytes, password ?? "", EphemeralKeySet);
                    }
                    catch (ArgumentException)
                    {
                        file.all.Import(bytes, password ?? "", X509KeyStorageFlags.UserKeySet);
                    }
                }
                catch (CryptographicException ex)
                {
                    if ((uint)ex.HResult == 0x80070056) // ERROR_INVALID_PASSWORD
                        throw new SigningException("password", "The password for the certificate file is wrong.");
                    throw new SigningException("file", "This certificate file couldn't be opened. Check the password, and that it's a .pfx or .p12 file with a private key.");
                }
                foreach (X509Certificate2 cert in file.all)
                {
                    if (file.Certificate == null && cert.HasPrivateKey) file.Certificate = cert;
                    else file.Others.Add(cert);
                }
                if (file.Certificate == null)
                {
                    file.Dispose();
                    throw new SigningException("file", "This certificate file doesn't contain a private key, so it can't sign.");
                }
                return file;
            }

            public void Dispose()
            {
                foreach (X509Certificate2 cert in all) cert.Reset();
            }
        }

        const X509KeyStorageFlags EphemeralKeySet = (X509KeyStorageFlags)32;

        // ---- Errors ----

        internal sealed class SigningException : Exception
        {
            public readonly string Code;
            public SigningException(string code, string message) : base(message) { Code = code; }
        }

        /// Turn the errors that Windows and card drivers report into ones the app can explain.
        static SigningException Explain(Exception ex)
        {
            var signing = ex as SigningException;
            if (signing != null) return signing;
            uint code;
            var win32 = ex as Win32Exception;
            if (win32 != null)
            {
                code = (uint)win32.NativeErrorCode;
                if (code < 0x10000) code = 0x80070000 | code; // plain Win32 error
            }
            else if (ex is CryptographicException)
            {
                code = (uint)ex.HResult;
            }
            else return null;

            switch (code)
            {
                case 0x800704C7: // ERROR_CANCELLED
                case 0x8010006E: // SCARD_W_CANCELLED_BY_USER
                case 0x80100002: // SCARD_E_CANCELLED
                case 0x80090036: // NTE_USER_CANCELLED
                    return new SigningException("cancelled", "Signing was cancelled.");
                case 0x8010006B: // SCARD_W_WRONG_CHV
                case 0x8010006F: // SCARD_W_CARD_NOT_AUTHENTICATED
                    return new SigningException("pin", "The PIN is wrong.");
                case 0x8010006C: // SCARD_W_CHV_BLOCKED
                    return new SigningException("blocked", "The card's PIN is blocked.");
                case 0x8010000C: // SCARD_E_NO_SMARTCARD
                case 0x80100069: // SCARD_W_REMOVED_CARD
                case 0x8010002E: // SCARD_E_NO_READERS_AVAILABLE
                case 0x80100017: // SCARD_E_READER_UNAVAILABLE
                case 0x8010001D: // SCARD_E_NO_SERVICE
                case 0x80100066: // SCARD_W_UNRESPONSIVE_CARD
                case 0x80100067: // SCARD_W_UNPOWERED_CARD
                case 0x8010000A: // SCARD_E_TIMEOUT
                    return new SigningException("card", "The card couldn't be read.");
                case 0x80090016: // NTE_BAD_KEYSET
                case 0x8009000D: // NTE_NO_KEY
                case 0x8009200B: // CRYPT_E_NO_KEY_PROPERTY
                    return new SigningException("key", "The private key for this certificate isn't available.");
                case 0x80090008: // NTE_BAD_ALGID
                case 0x80090029: // NTE_NOT_SUPPORTED
                    return new SigningException("algorithm", "This certificate's card or driver doesn't support SHA-256 signatures.");
            }
            return new SigningException("failed", ex.Message.Trim() + " (0x" + code.ToString("X8") + ")");
        }

        static string Error(string code, string message)
        {
            return "{\"error\":" + Json(message) + ",\"code\":" + Json(code) + "}";
        }

        // ---- Small helpers ----

        static Dictionary<string, string> ParseForm(string body)
        {
            var form = new Dictionary<string, string>();
            foreach (string pair in body.Split('&'))
            {
                if (pair.Length == 0) continue;
                int eq = pair.IndexOf('=');
                string key = Unescape(eq < 0 ? pair : pair.Substring(0, eq));
                form[key] = eq < 0 ? "" : Unescape(pair.Substring(eq + 1));
            }
            return form;
        }

        static string Unescape(string text)
        {
            return Uri.UnescapeDataString(text.Replace('+', ' '));
        }

        static string Field(Dictionary<string, string> form, string name)
        {
            string value;
            return form.TryGetValue(name, out value) ? value : null;
        }

        static byte[] FromHex(string hex)
        {
            if (hex == null || hex.Length % 2 != 0) return null;
            var bytes = new byte[hex.Length / 2];
            for (int i = 0; i < bytes.Length; i++)
            {
                if (!byte.TryParse(hex.Substring(i * 2, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out bytes[i])) return null;
            }
            return bytes;
        }

        /// A JSON string with everything outside printable ASCII escaped, so the reply
        /// survives any console code page on the way (see server.py).
        static string Json(string text)
        {
            var sb = new StringBuilder("\"");
            foreach (char c in text ?? "")
            {
                if (c == '"' || c == '\\') sb.Append('\\').Append(c);
                else if (c < 0x20 || c > 0x7e) sb.Append("\\u").Append(((int)c).ToString("x4"));
                else sb.Append(c);
            }
            return sb.Append('"').ToString();
        }

        internal const string RsaKeyOid = "1.2.840.113549.1.1.1";
        internal const string EcKeyOid = "1.2.840.10045.2.1";

        // ---- Windows APIs ----

        const int CertKeyProvInfoPropId = 2;
        const int AcquireWindowHandle = 0x80;
        const int AcquirePreferNCrypt = 0x20000;
        const int CertNCryptKeySpec = unchecked((int)0xFFFFFFFF);
        const int PpClientHwnd = 1;
        const int CalgSha256 = 0x800c;
        const int HpHashVal = 2;
        const int BCryptPadPkcs1 = 2;

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct Pkcs1PaddingInfo
        {
            public string AlgorithmId;
        }

        [DllImport("crypt32.dll", SetLastError = true)]
        static extern bool CertGetCertificateContextProperty(IntPtr cert, int propId, IntPtr data, ref int size);

        [DllImport("crypt32.dll", SetLastError = true)]
        static extern bool CryptAcquireCertificatePrivateKey(IntPtr cert, int flags, IntPtr parameters, out IntPtr key, out int keySpec, out bool callerFree);

        [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)]
        static extern int NCryptSetProperty(IntPtr handle, string property, ref IntPtr value, int size, int flags);

        [DllImport("ncrypt.dll")]
        static extern int NCryptSignHash(IntPtr key, ref Pkcs1PaddingInfo padding, byte[] hash, int hashSize, byte[] signature, int signatureSize, out int result, int flags);

        [DllImport("ncrypt.dll")]
        static extern int NCryptSignHash(IntPtr key, IntPtr padding, byte[] hash, int hashSize, byte[] signature, int signatureSize, out int result, int flags);

        [DllImport("ncrypt.dll")]
        static extern int NCryptFreeObject(IntPtr handle);

        [DllImport("advapi32.dll", SetLastError = true)]
        static extern bool CryptSetProvParam(IntPtr provider, int param, ref IntPtr data, int flags);

        [DllImport("advapi32.dll", SetLastError = true)]
        static extern bool CryptCreateHash(IntPtr provider, int algorithm, IntPtr key, int flags, out IntPtr hash);

        [DllImport("advapi32.dll", SetLastError = true)]
        static extern bool CryptSetHashParam(IntPtr hash, int param, byte[] data, int flags);

        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        static extern bool CryptSignHash(IntPtr hash, int keySpec, string description, int flags, byte[] signature, ref int length);

        [DllImport("advapi32.dll", SetLastError = true)]
        static extern bool CryptDestroyHash(IntPtr hash);

        [DllImport("advapi32.dll", SetLastError = true)]
        static extern bool CryptReleaseContext(IntPtr provider, int flags);
    }

    /// The CMS (PKCS #7) structures of a PAdES signature.
    static class Cms
    {
        const string Data = "1.2.840.113549.1.7.1";
        const string SignedDataType = "1.2.840.113549.1.7.2";
        internal const string Sha256 = "2.16.840.1.101.3.4.2.1";

        /// contentType, messageDigest and signingCertificateV2, the attributes PAdES requires.
        /// (PAdES carries the signing time in the PDF instead of a signing-time attribute.)
        public static byte[] SignedAttributes(byte[] digest, X509Certificate2 cert)
        {
            byte[] certHash;
            using (var sha = SHA256.Create()) certHash = sha.ComputeHash(cert.RawData);
            return Der.SetContents(
                Der.Sequence(Der.Oid("1.2.840.113549.1.9.3"), Der.Set(Der.Oid(Data))),
                Der.Sequence(Der.Oid("1.2.840.113549.1.9.4"), Der.Set(Der.OctetString(digest))),
                // SigningCertificateV2 { certs { ESSCertIDv2 { certHash } } }; SHA-256 is the default hash.
                Der.Sequence(Der.Oid("1.2.840.113549.1.9.16.2.47"), Der.Set(Der.Sequence(Der.Sequence(Der.Sequence(Der.OctetString(certHash)))))));
        }

        /// The signature as CMS stores it: RSA as is, ECDSA as a DER SEQUENCE.
        public static byte[] SignatureValue(byte[] raw, bool ec)
        {
            return ec ? EcdsaToDer(raw) : raw;
        }

        /// A timestamp token as the unsigned attribute id-aa-signatureTimeStampToken.
        public static byte[] TimestampAttribute(byte[] token)
        {
            return Der.Sequence(Der.Oid("1.2.840.113549.1.9.16.2.14"), Der.Set(token));
        }

        public static byte[] SignedData(X509Certificate2 cert, List<X509Certificate2> chain, byte[] signedAttributes, byte[] signature, bool ec,
            byte[] unsignedAttributes)
        {
            byte[] issuer, serial;
            IssuerAndSerial(cert.RawData, out issuer, out serial);
            byte[] signatureAlgorithm = ec
                ? Der.Sequence(Der.Oid("1.2.840.10045.4.3.2"))
                : Der.Sequence(Der.Oid("1.2.840.113549.1.1.11"), Der.Null);

            var signerParts = new List<byte[]>
            {
                Der.Integer(1),
                Der.Sequence(issuer, serial),
                Der.Sequence(Der.Oid(Sha256)),
                Der.WithTag(0xA0, signedAttributes),
                signatureAlgorithm,
                Der.OctetString(signature),
            };
            if (unsignedAttributes != null) signerParts.Add(Der.WithTag(0xA1, unsignedAttributes));
            byte[] signerInfo = Der.Sequence(signerParts.ToArray());

            var certs = new List<byte[]> { cert.RawData };
            foreach (X509Certificate2 c in chain) certs.Add(c.RawData);

            byte[] signedData = Der.Sequence(
                Der.Integer(1),
                Der.Set(Der.Sequence(Der.Oid(Sha256))),
                Der.Sequence(Der.Oid(Data)), // detached: the content is the PDF itself
                Der.WithTag(0xA0, Der.SetContents(certs.ToArray())),
                Der.Set(signerInfo));
            return Der.Sequence(Der.Oid(SignedDataType), Der.WithTag(0xA0, signedData));
        }

        /// The issuer name and serial number exactly as encoded in the certificate.
        static void IssuerAndSerial(byte[] cert, out byte[] issuer, out byte[] serial)
        {
            byte tag;
            int start, length;
            Der.Read(cert, 0, out tag, out start, out length);          // Certificate
            Der.Read(cert, start, out tag, out start, out length);      // TBSCertificate
            int pos = start;
            int next = Der.Read(cert, pos, out tag, out start, out length);
            if (tag == 0xA0)                                            // [0] version
            {
                pos = next;
                next = Der.Read(cert, pos, out tag, out start, out length);
            }
            serial = Der.Slice(cert, pos, next);
            pos = Der.Read(cert, next, out tag, out start, out length); // signature algorithm
            next = Der.Read(cert, pos, out tag, out start, out length);
            issuer = Der.Slice(cert, pos, next);
        }

        /// CNG returns ECDSA signatures as r || s; CMS wants SEQUENCE { r INTEGER, s INTEGER }.
        static byte[] EcdsaToDer(byte[] raw)
        {
            int half = raw.Length / 2;
            var r = new byte[half];
            var s = new byte[half];
            Array.Copy(raw, 0, r, 0, half);
            Array.Copy(raw, half, s, 0, half);
            return Der.Sequence(Der.UnsignedInteger(r), Der.UnsignedInteger(s));
        }
    }

    /// Trusted timestamps (RFC 3161) from a timestamp authority, for PAdES baseline B-T.
    static class Timestamp
    {
        const string TstInfoType = "1.2.840.113549.1.9.16.1.4";

        /// Ask the authority at url to timestamp a SHA-256 hash. Returns its TimeStampToken,
        /// once checked: validly signed, for this hash and this request.
        public static byte[] Request(string url, byte[] hash)
        {
            Uri uri;
            if (!Uri.TryCreate((url ?? "").Trim(), UriKind.Absolute, out uri) || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
                throw new SigningService.SigningException("timestamp", "The timestamp server's address isn't a web address (http:// or https://).");
            var nonce = new byte[8];
            using (var random = RandomNumberGenerator.Create()) random.GetBytes(nonce);
            nonce[0] = (byte)((nonce[0] & 0x7f) | 0x01);
            byte[] request = Der.Sequence(
                Der.Integer(1),
                Der.Sequence(Der.Sequence(Der.Oid(Cms.Sha256)), Der.OctetString(hash)),
                Der.UnsignedInteger(nonce),
                Der.Boolean(true)); // certReq: include the authority's certificate in the token

            string server = "The timestamp server " + uri.Host;
            byte[] reply;
            try
            {
                reply = Post(uri, request);
            }
            catch (WebException ex)
            {
                var answer = ex.Response as HttpWebResponse;
                if (answer != null)
                {
                    int code = (int)answer.StatusCode;
                    answer.Close();
                    throw new SigningService.SigningException("timestamp", server + " turned the request down (HTTP error " + code + "). Check its address.");
                }
                throw new SigningService.SigningException("timestamp", server + " couldn't be reached: " + ex.Message);
            }
            catch (IOException ex)
            {
                throw new SigningService.SigningException("timestamp", server + " couldn't be reached: " + ex.Message);
            }
            try
            {
                return Token(reply, hash, nonce, server);
            }
            catch (FormatException)
            {
                throw new SigningService.SigningException("timestamp", server + " sent an answer that isn't a timestamp.");
            }
            catch (CryptographicException)
            {
                throw new SigningService.SigningException("timestamp", server + " sent a timestamp that isn't validly signed.");
            }
        }

        static byte[] Post(Uri uri, byte[] body)
        {
            // Programs built without a target framework default to old TLS versions; https servers need 1.2.
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            var request = (HttpWebRequest)WebRequest.Create(uri);
            request.Method = "POST";
            request.ContentType = "application/timestamp-query";
            request.Accept = "application/timestamp-reply";
            request.UserAgent = "PDF Tool";
            request.Timeout = 20000;
            request.ReadWriteTimeout = 20000;
            request.ContentLength = body.Length;
            using (Stream stream = request.GetRequestStream()) stream.Write(body, 0, body.Length);
            using (var response = (HttpWebResponse)request.GetResponse())
            using (Stream stream = response.GetResponseStream())
            using (var buffer = new MemoryStream())
            {
                var chunk = new byte[8192];
                int n;
                while ((n = stream.Read(chunk, 0, chunk.Length)) > 0)
                {
                    buffer.Write(chunk, 0, n);
                    if (buffer.Length > (1 << 20)) throw new IOException("Its answer is too large.");
                }
                return buffer.ToArray();
            }
        }

        static byte[] Token(byte[] reply, byte[] hash, byte[] nonce, string server)
        {
            byte tag;
            int start, length, statusStart, statusLength, valueStart, valueLength;
            Der.Read(reply, 0, out tag, out start, out length);                            // TimeStampResp
            int end = start + length;
            int next = Der.Read(reply, start, out tag, out statusStart, out statusLength); // PKIStatusInfo
            Der.Read(reply, statusStart, out tag, out valueStart, out valueLength);        // status
            int status = 0;
            for (int i = 0; i < valueLength && i < 4; i++) status = (status << 8) | reply[valueStart + i];
            if (tag != 0x02 || status > 1 || next >= end)                                  // 0 granted, 1 granted with changes
                throw new SigningService.SigningException("timestamp", server + " refused to timestamp the signature (status " + status + ").");
            byte[] token = Der.Slice(reply, next, Der.Read(reply, next, out tag, out start, out length));

            var signed = new SignedCms();
            signed.Decode(token);
            signed.CheckSignature(true); // the authority's signature over the time and the hash
            if (signed.ContentInfo.ContentType.Value != TstInfoType) throw new FormatException("Not a timestamp.");
            byte[] info = Unwrap(signed.ContentInfo.Content);

            // TSTInfo: version, policy, messageImprint, serialNumber, genTime, then optionally accuracy, ordering, nonce...
            Der.Read(info, 0, out tag, out start, out length);
            int infoEnd = start + length;
            int pos = Der.Read(info, start, out tag, out valueStart, out valueLength);   // version
            pos = Der.Read(info, pos, out tag, out valueStart, out valueLength);         // policy
            int imprintStart, imprintLength;
            pos = Der.Read(info, pos, out tag, out imprintStart, out imprintLength);     // messageImprint
            int hashed = Der.Read(info, imprintStart, out tag, out valueStart, out valueLength);
            Der.Read(info, hashed, out tag, out valueStart, out valueLength);
            if (!SameInteger(info, valueStart, valueLength, hash, false))
                throw new SigningService.SigningException("timestamp", server + " timestamped something other than this signature.");
            pos = Der.Read(info, pos, out tag, out valueStart, out valueLength);         // serialNumber
            pos = Der.Read(info, pos, out tag, out valueStart, out valueLength);         // genTime
            while (pos < infoEnd)
            {
                int after = Der.Read(info, pos, out tag, out valueStart, out valueLength);
                if (tag == 0x02) // nonce: the first INTEGER after genTime
                {
                    if (SameInteger(info, valueStart, valueLength, nonce, true)) return token;
                    break;
                }
                pos = after;
            }
            throw new SigningService.SigningException("timestamp", server + " answered a different request.");
        }

        /// .NET Framework gives the content of non-data types with its OCTET STRING wrapper.
        static byte[] Unwrap(byte[] content)
        {
            if (content.Length > 2 && content[0] == 0x04)
            {
                byte tag;
                int start, length;
                Der.Read(content, 0, out tag, out start, out length);
                if (start + length == content.Length) return Der.Slice(content, start, start + length);
            }
            return content;
        }

        /// Compare bytes; as integers, ignoring leading zeros.
        static bool SameInteger(byte[] data, int start, int length, byte[] expected, bool asInteger)
        {
            int skipData = 0, skipExpected = 0;
            if (asInteger)
            {
                while (skipData < length - 1 && data[start + skipData] == 0) skipData++;
                while (skipExpected < expected.Length - 1 && expected[skipExpected] == 0) skipExpected++;
            }
            if (length - skipData != expected.Length - skipExpected) return false;
            for (int i = 0; i < length - skipData; i++)
                if (data[start + skipData + i] != expected[skipExpected + i]) return false;
            return true;
        }
    }

    /// Just enough DER (ASN.1) encoding and decoding for CMS.
    static class Der
    {
        public static readonly byte[] Null = { 0x05, 0x00 };

        public static byte[] WithTag(byte tag, params byte[][] parts)
        {
            int length = 0;
            foreach (byte[] part in parts) length += part.Length;
            var ms = new MemoryStream(length + 6);
            ms.WriteByte(tag);
            if (length < 0x80)
            {
                ms.WriteByte((byte)length);
            }
            else
            {
                var bytes = new List<byte>();
                for (int n = length; n > 0; n >>= 8) bytes.Insert(0, (byte)(n & 0xff));
                ms.WriteByte((byte)(0x80 | bytes.Count));
                foreach (byte b in bytes) ms.WriteByte(b);
            }
            foreach (byte[] part in parts) ms.Write(part, 0, part.Length);
            return ms.ToArray();
        }

        public static byte[] Sequence(params byte[][] parts) { return WithTag(0x30, parts); }

        public static byte[] Set(params byte[][] items) { return WithTag(0x31, SetContents(items)); }

        /// The contents of a DER SET OF: the encoded items in ascending byte order.
        public static byte[] SetContents(params byte[][] items)
        {
            var sorted = new List<byte[]>(items);
            sorted.Sort(Compare);
            var ms = new MemoryStream();
            foreach (byte[] item in sorted) ms.Write(item, 0, item.Length);
            return ms.ToArray();
        }

        static int Compare(byte[] a, byte[] b)
        {
            for (int i = 0; i < Math.Min(a.Length, b.Length); i++)
                if (a[i] != b[i]) return a[i].CompareTo(b[i]);
            return a.Length.CompareTo(b.Length);
        }

        public static byte[] OctetString(byte[] data) { return WithTag(0x04, data); }

        public static byte[] Boolean(bool value) { return new byte[] { 0x01, 0x01, (byte)(value ? 0xFF : 0x00) }; }

        public static byte[] Integer(int value) { return UnsignedInteger(new[] { (byte)value }); }

        public static byte[] UnsignedInteger(byte[] bigEndian)
        {
            int skip = 0;
            while (skip < bigEndian.Length - 1 && bigEndian[skip] == 0) skip++;
            bool pad = (bigEndian[skip] & 0x80) != 0;
            var content = new byte[bigEndian.Length - skip + (pad ? 1 : 0)];
            Array.Copy(bigEndian, skip, content, pad ? 1 : 0, bigEndian.Length - skip);
            return WithTag(0x02, content);
        }

        public static byte[] Oid(string dotted)
        {
            string[] parts = dotted.Split('.');
            var ms = new MemoryStream();
            WriteBase128(ms, long.Parse(parts[0]) * 40 + long.Parse(parts[1]));
            for (int i = 2; i < parts.Length; i++) WriteBase128(ms, long.Parse(parts[i]));
            return WithTag(0x06, ms.ToArray());
        }

        static void WriteBase128(Stream s, long value)
        {
            var bytes = new List<byte> { (byte)(value & 0x7f) };
            for (value >>= 7; value > 0; value >>= 7) bytes.Insert(0, (byte)(0x80 | (value & 0x7f)));
            foreach (byte b in bytes) s.WriteByte(b);
        }

        /// Read the element at pos. Returns where the next element starts.
        public static int Read(byte[] data, int pos, out byte tag, out int contentStart, out int contentLength)
        {
            if (pos + 2 > data.Length) throw new FormatException("Truncated DER data.");
            tag = data[pos];
            int first = data[pos + 1];
            int p = pos + 2;
            if (first < 0x80)
            {
                contentLength = first;
            }
            else
            {
                int count = first & 0x7f;
                if (count == 0 || count > 4 || p + count > data.Length) throw new FormatException("Unsupported DER length.");
                contentLength = 0;
                for (int i = 0; i < count; i++) contentLength = (contentLength << 8) | data[p++];
            }
            contentStart = p;
            if (contentLength < 0 || p + contentLength > data.Length) throw new FormatException("Truncated DER data.");
            return p + contentLength;
        }

        public static byte[] Slice(byte[] data, int start, int end)
        {
            var result = new byte[end - start];
            Array.Copy(data, start, result, 0, result.Length);
            return result;
        }
    }
}
