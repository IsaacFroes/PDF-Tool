// Digital signatures for PDF Tool.
//
// The web app prepares the PDF and sends only the SHA-256 digest of the bytes
// to be signed. This file finds the person's certificates (the ones installed
// in Windows, including those on a smart card such as the Spanish DNIe, or a
// .pfx/.p12 file) and returns a detached CMS signature (PAdES, ETSI.CAdES.detached)
// over that digest. Windows itself asks for the card's PIN. It can add a trusted
// timestamp from a timestamp authority (PAdES baseline B-T), check online
// whether a certificate has been revoked, gather the revocation data that keeps a
// signature verifiable for years (PAdES B-LT), timestamp whole documents (B-LTA),
// and report whether the certificates of a signature found in a PDF are trusted.
//
// It is compiled into PDF Tool Helper.exe (see helper.cs) and, when running from
// source, loaded by server.py through PowerShell. Both call SigningService.Handle.
// Written for the C# 5 compiler that ships with Windows (no newer syntax).

using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Reflection;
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

        // ---- The language of messages ----

        [ThreadStatic] static string language; // "es" or "pt-BR" from the request's "lang" field; English when null

        /// <summary>
        /// A message in the language the app uses: english looked up in Texts, with
        /// {0}, {1}... filled in from args. Called on the thread that handles the request.
        /// </summary>
        internal static string T(string english, params object[] args)
        {
            string[] found;
            string text = english;
            if (language != null && Texts.TryGetValue(english, out found)) text = language == "es" ? found[0] : found[1];
            return args.Length == 0 ? text : string.Format(CultureInfo.InvariantCulture, text, args);
        }

        /// <summary>The culture dates are written in, for the language in use.</summary>
        internal static CultureInfo Culture
        {
            get { return language != null ? new CultureInfo(language == "es" ? "es-ES" : "pt-BR") : CultureInfo.CurrentCulture; }
        }

        /// <summary>Messages by their English text: { Spanish (Spain), Portuguese (Brazil) }.</summary>
        static readonly Dictionary<string, string[]> Texts = new Dictionary<string, string[]>
        {
            { "Signing was cancelled.", new[] { "Se canceló la firma.", "A assinatura foi cancelada." } },
            { "This kind of document can't be converted.", new[] { "Este tipo de documento no se puede convertir.", "Este tipo de documento não pode ser convertido." } },
            { "To add Word documents, PDF Tool needs Microsoft Word or LibreOffice installed on this computer.", new[] { "Para añadir documentos de Word, PDF Tool necesita que Microsoft Word o LibreOffice estén instalados en este ordenador.", "Para adicionar documentos do Word, o PDF Tool precisa do Microsoft Word ou do LibreOffice instalado neste computador." } },
            { "The document couldn't be converted to PDF.", new[] { "No se pudo convertir el documento a PDF.", "Não foi possível converter o documento em PDF." } },
            { "Word took too long to convert the document.", new[] { "Word tardó demasiado en convertir el documento.", "O Word demorou demais para converter o documento." } },
            { "LibreOffice took too long to convert the document.", new[] { "LibreOffice tardó demasiado en convertir el documento.", "O LibreOffice demorou demais para converter o documento." } },
            { "The document is password-protected. Open it in Word, remove its password, and add it again.", new[] { "El documento está protegido con contraseña. Ábrelo en Word, quítale la contraseña y vuelve a añadirlo.", "O documento está protegido por senha. Abra-o no Word, remova a senha e adicione-o de novo." } },
            { "Word couldn't convert the document: {0}", new[] { "Word no pudo convertir el documento: {0}", "O Word não conseguiu converter o documento: {0}" } },
            { "The PIN is wrong.", new[] { "El PIN no es correcto.", "O PIN está errado." } },
            { "The card's PIN is blocked.", new[] { "El PIN de la tarjeta está bloqueado.", "O PIN do cartão está bloqueado." } },
            { "The card couldn't be read.", new[] { "No se pudo leer la tarjeta.", "Não foi possível ler o cartão." } },
            { "The private key for this certificate isn't available.", new[] { "La clave privada de este certificado no está disponible.", "A chave privada deste certificado não está disponível." } },
            { "No certificate was chosen.", new[] { "No se ha elegido ningún certificado.", "Nenhum certificado foi escolhido." } },
            { "This certificate expired on {0}.", new[] { "Este certificado caducó el {0}.", "Este certificado expirou em {0}." } },
            { "This certificate isn't valid until {0}.", new[] { "Este certificado no es válido hasta el {0}.", "Este certificado só é válido a partir de {0}." } },
            { "Signing failed: {0}", new[] { "No se pudo firmar: {0}", "Não foi possível assinar: {0}" } },
            { "Signing with your card\u2026\nIf Windows asks for your PIN, enter it to sign the PDF.", new[] { "Firmando con tu tarjeta\u2026\nSi Windows te pide el PIN, escríbelo para firmar el PDF.", "Assinando com seu cartão\u2026\nSe o Windows pedir o PIN, digite-o para assinar o PDF." } },
            { "This certificate's key type isn't supported by its card driver.", new[] { "El controlador de la tarjeta no admite el tipo de clave de este certificado.", "O driver do cartão não suporta o tipo de chave deste certificado." } },
            { "This certificate has been revoked, so it can't be used to sign anymore.", new[] { "Este certificado ha sido revocado, así que ya no se puede usar para firmar.", "Este certificado foi revogado, então não pode mais ser usado para assinar." } },
            { "The authority that issued this certificate ({0}) has been revoked, so the certificate can't be used to sign anymore.", new[] { "La autoridad que emitió este certificado ({0}) ha sido revocada, así que el certificado ya no se puede usar para firmar.", "A autoridade que emitiu este certificado ({0}) foi revogada, então o certificado não pode mais ser usado para assinar." } },
            { "The certificate of the authority that issued it couldn't be found.", new[] { "No se encontró el certificado de la autoridad que lo emitió.", "O certificado da autoridade que o emitiu não foi encontrado." } },
            { "It comes from an authority this computer doesn't trust, so its issuer can't be asked whether it has been revoked.", new[] { "Procede de una autoridad en la que este equipo no confía, así que no se puede preguntar a su emisor si ha sido revocado.", "Ele vem de uma autoridade em que este computador não confia, então não é possível perguntar ao emissor se ele foi revogado." } },
            { "Its issuer's revocation service couldn't be reached. Check your internet connection.", new[] { "No se pudo contactar con el servicio de revocación de su emisor. Comprueba tu conexión a internet.", "Não foi possível acessar o serviço de revogação do emissor. Verifique sua conexão com a internet." } },
            { "Its issuer doesn't say whether it has been revoked, or the answer couldn't be fetched.", new[] { "Su emisor no indica si ha sido revocado, o no se pudo obtener la respuesta.", "O emissor não informa se ele foi revogado, ou não foi possível obter a resposta." } },
            { "The signature has no certificate.", new[] { "La firma no tiene certificado.", "A assinatura não tem certificado." } },
            { "The authority that issued it ({0}) has been revoked.", new[] { "La autoridad que lo emitió ({0}) ha sido revocada.", "A autoridade que o emitiu ({0}) foi revogada." } },
            { "Windows doesn't ask authorities it doesn't trust.", new[] { "Windows no consulta a las autoridades en las que no confía.", "O Windows não consulta autoridades em que não confia." } },
            { "The issuer's revocation service couldn't be reached.", new[] { "No se pudo contactar con el servicio de revocación del emisor.", "Não foi possível acessar o serviço de revogação do emissor." } },
            { "The issuer no longer says, which is usual once a certificate has expired.", new[] { "El emisor ya no lo indica, algo habitual cuando un certificado ha caducado.", "O emissor não informa mais, o que é comum depois que um certificado expira." } },
            { "No certificate file was given.", new[] { "No se ha indicado ningún archivo de certificado.", "Nenhum arquivo de certificado foi informado." } },
            { "The certificate file couldn't be read.", new[] { "No se pudo leer el archivo de certificado.", "Não foi possível ler o arquivo de certificado." } },
            { "The password for the certificate file is wrong.", new[] { "La contraseña del archivo de certificado no es correcta.", "A senha do arquivo de certificado está errada." } },
            { "This certificate file couldn't be opened. Check the password, and that it's a .pfx or .p12 file with a private key.", new[] { "No se pudo abrir este archivo de certificado. Comprueba la contraseña y que sea un archivo .pfx o .p12 con clave privada.", "Não foi possível abrir este arquivo de certificado. Verifique a senha e se é um arquivo .pfx ou .p12 com chave privada." } },
            { "This certificate file doesn't contain a private key, so it can't sign.", new[] { "Este archivo de certificado no contiene una clave privada, así que no puede firmar.", "Este arquivo de certificado não contém uma chave privada, então não pode assinar." } },
            { "This certificate's card or driver doesn't support SHA-256 signatures.", new[] { "La tarjeta o el controlador de este certificado no admiten firmas SHA-256.", "O cartão ou o driver deste certificado não suporta assinaturas SHA-256." } },
            { "The request is missing data or has invalid data.", new[] { "A la solicitud le faltan datos o tiene datos no válidos.", "Faltam dados na solicitação ou ela tem dados inválidos." } },
            { "The document digest is missing or invalid.", new[] { "Falta el resumen del documento o no es válido.", "O resumo do documento está ausente ou é inválido." } },
            { "Unknown signing request.", new[] { "Solicitud de firma desconocida.", "Solicitação de assinatura desconhecida." } },
            { "The timestamp server's address isn't a web address (http:// or https://).", new[] { "La dirección del servidor de sellado de tiempo no es una dirección web (http:// o https://).", "O endereço do servidor de carimbo do tempo não é um endereço web (http:// ou https://)." } },
            { "The timestamp server {0} turned the request down (HTTP error {1}). Check its address.", new[] { "El servidor de sellado de tiempo {0} rechazó la solicitud (error HTTP {1}). Comprueba su dirección.", "O servidor de carimbo do tempo {0} recusou a solicitação (erro HTTP {1}). Verifique o endereço." } },
            { "The timestamp server {0} couldn't be reached: {1}", new[] { "No se pudo contactar con el servidor de sellado de tiempo {0}: {1}", "Não foi possível acessar o servidor de carimbo do tempo {0}: {1}" } },
            { "The timestamp server {0} sent an answer that isn't a timestamp.", new[] { "El servidor de sellado de tiempo {0} envió una respuesta que no es un sello de tiempo.", "O servidor de carimbo do tempo {0} enviou uma resposta que não é um carimbo do tempo." } },
            { "The timestamp server {0} sent a timestamp that isn't validly signed.", new[] { "El servidor de sellado de tiempo {0} envió un sello de tiempo sin una firma válida.", "O servidor de carimbo do tempo {0} enviou um carimbo do tempo sem uma assinatura válida." } },
            { "The timestamp server {0} refused to timestamp the signature (status {1}).", new[] { "El servidor de sellado de tiempo {0} se negó a sellar la firma (estado {1}).", "O servidor de carimbo do tempo {0} se recusou a carimbar a assinatura (status {1})." } },
            { "The timestamp server {0} timestamped something other than this signature.", new[] { "El servidor de sellado de tiempo {0} selló algo distinto de esta firma.", "O servidor de carimbo do tempo {0} carimbou algo diferente desta assinatura." } },
            { "The timestamp server {0} answered a different request.", new[] { "El servidor de sellado de tiempo {0} respondió a otra solicitud.", "O servidor de carimbo do tempo {0} respondeu a outra solicitação." } },
        };

        /// <summary>
        /// Answer a request from the web app. action is "certs", "inspect", "check", "sign",
        /// "timestamp", "validation", "trust" or "convert" (a Word document to PDF);
        /// body holds form-encoded fields. Returns the HTTP status; json gets the reply.
        /// </summary>
        public static int Handle(string action, string body, out string json)
        {
            try
            {
                Dictionary<string, string> form = ParseForm(body ?? "");
                string lang = Field(form, "lang");
                language = lang == "es" || lang == "pt-BR" ? lang : null;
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
                    if (digest == null || digest.Length != 32) throw new SigningException("request", T("The document digest is missing or invalid."));
                    byte[] cms;
                    string timestampError;
                    lock (SignLock) cms = Sign(form, digest, out timestampError);
                    json = "{\"cms\":" + Json(Convert.ToBase64String(cms))
                        + (timestampError != null ? ",\"timestampError\":" + Json(timestampError) : "") + "}";
                    return 200;
                }
                if (action == "timestamp")
                {
                    byte[] digest = FromHex(Field(form, "digest"));
                    if (digest == null || digest.Length != 32) throw new SigningException("request", T("The document digest is missing or invalid."));
                    byte[] token = Timestamp.Request(Field(form, "tsa"), digest);
                    json = "{\"token\":" + Json(Convert.ToBase64String(token)) + "}";
                    return 200;
                }
                if (action == "validation")
                {
                    json = Validation.Collect(FromBase64(Field(form, "cms")));
                    return 200;
                }
                if (action == "trust")
                {
                    json = TrustReport(form);
                    return 200;
                }
                if (action == "convert")
                {
                    byte[] pdf = Documents.ToPdf(Field(form, "name"), FromBase64(Field(form, "data")));
                    json = "{\"pdf\":" + Json(Convert.ToBase64String(pdf)) + "}";
                    return 200;
                }
                json = Error("request", T("Unknown signing request."));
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
            if (string.IsNullOrEmpty(id)) throw new SigningException("request", T("No certificate was chosen."));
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
            if (now > cert.NotAfter) throw new SigningException("expired", T("This certificate expired on {0}.", cert.NotAfter.ToString("d", Culture)));
            if (now < cert.NotBefore) throw new SigningException("expired", T("This certificate isn't valid until {0}.", cert.NotBefore.ToString("d", Culture)));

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
        /// behind PDF Tool.
        static byte[] OnSigningThread(bool showWindow, Func<IntPtr, byte[]> work)
        {
            byte[] result = null;
            Exception error = null;
            string waiting = T("Signing with your card\u2026\nIf Windows asks for your PIN, enter it to sign the PDF.");
            var thread = new Thread(() =>
            {
                Form window = null;
                try
                {
                    IntPtr hwnd = IntPtr.Zero;
                    if (showWindow)
                    {
                        window = new WaitingWindow(waiting);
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
                throw new SigningException("failed", T("Signing failed: {0}", error.Message));
            }
            return result;
        }

        sealed class WaitingWindow : Form
        {
            public WaitingWindow(string message)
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
                    Text = message,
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
                if (ec) throw new SigningException("algorithm", T("This certificate's key type isn't supported by its card driver."));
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
        internal static List<X509Certificate2> Chain(X509Certificate2 signer, X509Certificate2Collection extra)
        {
            X509Certificate2Collection pool = Pool(extra);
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

        /// The certificate, the authorities above it and, when found, its root.
        internal static List<X509Certificate2> FullChain(X509Certificate2 cert, X509Certificate2Collection extra)
        {
            X509Certificate2Collection pool = Pool(extra);
            var chain = new List<X509Certificate2> { cert };
            X509Certificate2 current = cert;
            for (int depth = 0; depth < 8 && !IsSelfIssued(current); depth++)
            {
                X509Certificate2 issuer = FindIssuer(current, pool);
                if (issuer == null) break;
                chain.Add(issuer);
                current = issuer;
            }
            return chain;
        }

        /// The given certificates, those of the Windows certificate stores' authorities, and the EU's.
        static X509Certificate2Collection Pool(X509Certificate2Collection extra)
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
            pool.AddRange(EuAuthorities.Certificates);
            return pool;
        }

        internal static X509Certificate2 FindIssuer(X509Certificate2 cert, X509Certificate2Collection pool)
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

        internal static bool IsSelfIssued(X509Certificate2 cert)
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
            AuthorityChain chain = AuthorityChain.Find(cert, extra, DateTime.Now, 20);
            if (chain.RevokedAt >= 0)
            {
                return RevocationReply("revoked", chain.RevokedAt == 0
                    ? T("This certificate has been revoked, so it can't be used to sign anymore.")
                    : T("The authority that issued this certificate ({0}) has been revoked, so the certificate can't be used to sign anymore.",
                        chain.Certificates[chain.RevokedAt].GetNameInfo(X509NameType.SimpleName, false)));
            }
            // The likeliest cause first: Windows doesn't ask about certificates from an
            // authority it doesn't trust, and reports that as "offline".
            string unknown = null;
            if (!chain.Complete)
                unknown = T("The certificate of the authority that issued it couldn't be found.");
            else if (!chain.Trusted)
                unknown = T("It comes from an authority this computer doesn't trust, so its issuer can't be asked whether it has been revoked.");
            else if (chain.Has(X509ChainStatusFlags.OfflineRevocation))
                unknown = T("Its issuer's revocation service couldn't be reached. Check your internet connection.");
            else if (chain.Has(X509ChainStatusFlags.RevocationStatusUnknown))
                unknown = T("Its issuer doesn't say whether it has been revoked, or the answer couldn't be fetched.");
            return unknown == null ? RevocationReply("good", null) : RevocationReply("unknown", unknown);
        }

        static string RevocationReply(string result, string detail)
        {
            return "{\"revocation\":" + Json(result) + (detail != null ? ",\"detail\":" + Json(detail) : "") + "}";
        }

        // ---- Signatures found in a PDF ----

        /// Whether the certificates of a signature found in a PDF lead to an authority Windows
        /// trusts or the EU has approved, were valid when it was signed, and haven't been revoked.
        /// Fields: certs (base64, comma-separated, the signer's first), time (when it was
        /// signed, ISO 8601), timestamped ("1" when that time comes from a timestamp).
        static string TrustReport(Dictionary<string, string> form)
        {
            var all = new X509Certificate2Collection();
            X509Certificate2 leaf = null;
            foreach (string part in (Field(form, "certs") ?? "").Split(','))
            {
                if (part.Length == 0) continue;
                var cert = new X509Certificate2(FromBase64(part));
                if (leaf == null) leaf = cert;
                all.Add(cert);
            }
            if (leaf == null) throw new SigningException("request", T("The signature has no certificate."));
            DateTime when;
            bool hasTime = DateTime.TryParse(Field(form, "time") ?? "", CultureInfo.InvariantCulture,
                DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out when);
            bool timestamped = Field(form, "timestamped") == "1";

            AuthorityChain chain = AuthorityChain.Find(leaf, all, hasTime ? when.ToLocalTime() : DateTime.Now, 15);
            string trust = chain.Broken ? "broken" : !chain.Complete ? "incomplete" : chain.Trusted ? "trusted" : "untrusted";

            string revocation, detail = null, revokedOn = null;
            if (chain.RevokedAt >= 0)
            {
                // When was it revoked? Only the issuer's OCSP service says.
                X509Certificate2 cert = chain.Certificates[chain.RevokedAt];
                X509Certificate2 issuer = chain.RevokedAt + 1 < chain.Certificates.Count ? chain.Certificates[chain.RevokedAt + 1] : null;
                int status;
                DateTime date;
                if (issuer != null) Ocsp.Fetch(cert, issuer, out status, out date);
                else { status = -1; date = DateTime.MinValue; }
                if (status != 1 && Validation.RevocationDate(cert, out date)) status = 1;
                if (status == 1) revokedOn = date.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ", CultureInfo.InvariantCulture);
                revocation = status == 1 && hasTime && timestamped && date.ToUniversalTime() > when ? "revokedLater" : "revoked";
                if (chain.RevokedAt > 0) detail = T("The authority that issued it ({0}) has been revoked.", cert.GetNameInfo(X509NameType.SimpleName, false));
            }
            else if (trust == "trusted" && !chain.Has(X509ChainStatusFlags.OfflineRevocation | X509ChainStatusFlags.RevocationStatusUnknown))
            {
                revocation = "good";
            }
            else
            {
                revocation = "unknown";
                // Windows also says "offline" about authorities it has no reason to ask.
                detail =
                    trust == "incomplete" ? T("The certificate of the authority that issued it couldn't be found.") :
                    trust == "untrusted" ? T("Windows doesn't ask authorities it doesn't trust.") :
                    trust == "broken" ? null :
                    chain.Has(X509ChainStatusFlags.OfflineRevocation) ? T("The issuer's revocation service couldn't be reached.") :
                    T("The issuer no longer says, which is usual once a certificate has expired.");
            }
            var names = new List<string>();
            foreach (X509Certificate2 cert in chain.Certificates) names.Add(Json(cert.GetNameInfo(X509NameType.SimpleName, false)));
            return "{\"trust\":" + Json(trust)
                + (chain.Trusted ? ",\"trustedBy\":" + Json(chain.ByEu ? "eu" : "windows") : "")
                + ",\"timeValid\":" + (chain.Has(X509ChainStatusFlags.NotTimeValid) ? "false" : "true")
                + ",\"revocation\":" + Json(revocation)
                + (revokedOn != null ? ",\"revokedOn\":" + Json(revokedOn) : "")
                + (detail != null ? ",\"detail\":" + Json(detail) : "")
                + ",\"chain\":[" + string.Join(",", names) + "]}";
        }

        // ---- Certificate files (.pfx / .p12) ----

        sealed class CertificateFile : IDisposable
        {
            public X509Certificate2 Certificate;
            public X509Certificate2Collection Others = new X509Certificate2Collection();
            X509Certificate2Collection all;

            public static CertificateFile Open(string base64, string password)
            {
                if (string.IsNullOrEmpty(base64)) throw new SigningException("request", T("No certificate file was given."));
                byte[] bytes;
                try
                {
                    bytes = Convert.FromBase64String(base64);
                }
                catch (FormatException)
                {
                    throw new SigningException("request", T("The certificate file couldn't be read."));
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
                        throw new SigningException("password", T("The password for the certificate file is wrong."));
                    throw new SigningException("file", T("This certificate file couldn't be opened. Check the password, and that it's a .pfx or .p12 file with a private key."));
                }
                foreach (X509Certificate2 cert in file.all)
                {
                    if (file.Certificate == null && cert.HasPrivateKey) file.Certificate = cert;
                    else file.Others.Add(cert);
                }
                if (file.Certificate == null)
                {
                    file.Dispose();
                    throw new SigningException("file", T("This certificate file doesn't contain a private key, so it can't sign."));
                }
                return file;
            }

            public void Dispose()
            {
                foreach (X509Certificate2 cert in all) cert.Reset();
            }
        }

        const X509KeyStorageFlags EphemeralKeySet = (X509KeyStorageFlags)32;

        // ---- Word documents to PDF ----

        /// <summary>
        /// Documents (.docx, .doc, .odt, .rtf…) made into PDFs by Microsoft Word or, without
        /// it, LibreOffice: whichever is installed does the layout, so the PDF looks as the
        /// document does there. The document goes into a private temporary folder, deleted after.
        /// </summary>
        internal static class Documents
        {
            static readonly object Gate = new object(); // one conversion at a time
            static readonly string[] Extensions = { ".docx", ".docm", ".doc", ".dotx", ".dot", ".odt", ".rtf" };
            const string NoPassword = "#PDF Tool: no password#"; // makes Word fail instead of asking for one

            public static byte[] ToPdf(string name, byte[] data)
            {
                string ext = Path.GetExtension(name ?? "").ToLowerInvariant();
                if (Array.IndexOf(Extensions, ext) < 0) throw new SigningException("request", T("This kind of document can't be converted."));
                string dir = Path.Combine(Path.GetTempPath(), "PDFTool-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(dir);
                try
                {
                    string input = Path.Combine(dir, "document" + ext);
                    string output = Path.Combine(dir, "document.pdf");
                    File.WriteAllBytes(input, data);
                    lock (Gate)
                    {
                        string soffice = FindLibreOffice();
                        Type word = Type.GetTypeFromProgID("Word.Application");
                        if (word == null && soffice == null)
                            throw new SigningException("no-converter", T("To add Word documents, PDF Tool needs Microsoft Word or LibreOffice installed on this computer."));
                        if (word != null)
                        {
                            try
                            {
                                WithWord(word, input, output);
                            }
                            catch (SigningException)
                            {
                                if (soffice == null || File.Exists(output)) throw;
                            }
                        }
                        if (!File.Exists(output)) WithLibreOffice(soffice, dir, input);
                    }
                    if (!File.Exists(output)) throw new SigningException("convert", T("The document couldn't be converted to PDF."));
                    return File.ReadAllBytes(output);
                }
                finally
                {
                    try { Directory.Delete(dir, true); }
                    catch (IOException) { }
                    catch (UnauthorizedAccessException) { }
                }
            }

            /// Word, through COM, on a thread of its own (Office wants a single-threaded apartment).
            static void WithWord(Type type, string input, string output)
            {
                Exception failure = null;
                var thread = new Thread(() =>
                {
                    object app = null, docs = null, doc = null;
                    try
                    {
                        app = Activator.CreateInstance(type);
                        Set(app, "Visible", false);
                        Set(app, "DisplayAlerts", 0); // wdAlertsNone
                        try { Set(app, "AutomationSecurity", 3); } // msoAutomationSecurityForceDisable: no macros run
                        catch (Exception) { }
                        docs = Get(app, "Documents");
                        object m = Type.Missing;
                        // Open(FileName, ConfirmConversions, ReadOnly, AddToRecentFiles, PasswordDocument, PasswordTemplate,
                        //      Revert, WritePasswordDocument, WritePasswordTemplate, Format, Encoding, Visible, OpenAndRepair,
                        //      DocumentDirection, NoEncodingDialog)
                        doc = Call(docs, "Open", input, false, true, false, NoPassword, NoPassword, true, m, m, m, m, false, false, m, true);
                        // ExportAsFixedFormat(OutputFileName, ExportFormat = PDF, OpenAfterExport, OptimizeFor = print,
                        //      Range = whole document, From, To, Item = content, IncludeDocProps, KeepIRM,
                        //      CreateBookmarks = from headings, DocStructureTags, BitmapMissingFonts, UseISO19005_1)
                        Call(doc, "ExportAsFixedFormat", output, 17, false, 0, 0, 1, 1, 0, true, true, 1, true, true, false);
                    }
                    catch (Exception ex)
                    {
                        failure = ex is System.Reflection.TargetInvocationException && ex.InnerException != null ? ex.InnerException : ex;
                    }
                    finally
                    {
                        if (doc != null)
                        {
                            try { Call(doc, "Close", 0); } // wdDoNotSaveChanges
                            catch (Exception) { }
                            Marshal.ReleaseComObject(doc);
                        }
                        if (docs != null) Marshal.ReleaseComObject(docs);
                        if (app != null)
                        {
                            try { Call(app, "Quit", 0); }
                            catch (Exception) { }
                            Marshal.ReleaseComObject(app);
                        }
                    }
                });
                thread.SetApartmentState(ApartmentState.STA);
                thread.IsBackground = true;
                thread.Start();
                if (!thread.Join(TimeSpan.FromMinutes(5))) throw new SigningException("convert", T("Word took too long to convert the document."));
                if (failure != null)
                {
                    string message = failure.Message.Trim();
                    if (message.IndexOf("password", StringComparison.OrdinalIgnoreCase) >= 0 || message.IndexOf("contrase", StringComparison.OrdinalIgnoreCase) >= 0 || message.IndexOf("senha", StringComparison.OrdinalIgnoreCase) >= 0)
                        throw new SigningException("convert", T("The document is password-protected. Open it in Word, remove its password, and add it again."));
                    throw new SigningException("convert", T("Word couldn't convert the document: {0}", message));
                }
            }

            static void WithLibreOffice(string soffice, string dir, string input)
            {
                // A profile of its own, so a LibreOffice that's already open doesn't get in the way.
                string profile = new Uri(Path.Combine(dir, "profile")).AbsoluteUri;
                var info = new System.Diagnostics.ProcessStartInfo(soffice,
                    "-env:UserInstallation=" + profile + " --headless --norestore --convert-to pdf --outdir \"" + dir + "\" \"" + input + "\"")
                {
                    UseShellExecute = false,
                    CreateNoWindow = true,
                };
                using (var process = System.Diagnostics.Process.Start(info))
                {
                    if (!process.WaitForExit(5 * 60 * 1000))
                    {
                        try { process.Kill(); }
                        catch (Exception) { }
                        throw new SigningException("convert", T("LibreOffice took too long to convert the document."));
                    }
                }
            }

            static string FindLibreOffice()
            {
                foreach (var folder in new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86 })
                {
                    string root = Environment.GetFolderPath(folder);
                    if (string.IsNullOrEmpty(root)) continue;
                    string path = Path.Combine(root, "LibreOffice", "program", "soffice.exe");
                    if (File.Exists(path)) return path;
                }
                return null;
            }

            static object Call(object target, string name, params object[] args)
            {
                return target.GetType().InvokeMember(name, System.Reflection.BindingFlags.InvokeMethod, null, target, args);
            }

            static object Get(object target, string name)
            {
                return target.GetType().InvokeMember(name, System.Reflection.BindingFlags.GetProperty, null, target, null);
            }

            static void Set(object target, string name, object value)
            {
                target.GetType().InvokeMember(name, System.Reflection.BindingFlags.SetProperty, null, target, new[] { value });
            }
        }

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
                    return new SigningException("cancelled", T("Signing was cancelled."));
                case 0x8010006B: // SCARD_W_WRONG_CHV
                case 0x8010006F: // SCARD_W_CARD_NOT_AUTHENTICATED
                    return new SigningException("pin", T("The PIN is wrong."));
                case 0x8010006C: // SCARD_W_CHV_BLOCKED
                    return new SigningException("blocked", T("The card's PIN is blocked."));
                case 0x8010000C: // SCARD_E_NO_SMARTCARD
                case 0x80100069: // SCARD_W_REMOVED_CARD
                case 0x8010002E: // SCARD_E_NO_READERS_AVAILABLE
                case 0x80100017: // SCARD_E_READER_UNAVAILABLE
                case 0x8010001D: // SCARD_E_NO_SERVICE
                case 0x80100066: // SCARD_W_UNRESPONSIVE_CARD
                case 0x80100067: // SCARD_W_UNPOWERED_CARD
                case 0x8010000A: // SCARD_E_TIMEOUT
                    return new SigningException("card", T("The card couldn't be read."));
                case 0x80090016: // NTE_BAD_KEYSET
                case 0x8009000D: // NTE_NO_KEY
                case 0x8009200B: // CRYPT_E_NO_KEY_PROPERTY
                    return new SigningException("key", T("The private key for this certificate isn't available."));
                case 0x80090008: // NTE_BAD_ALGID
                case 0x80090029: // NTE_NOT_SUPPORTED
                    return new SigningException("algorithm", T("This certificate's card or driver doesn't support SHA-256 signatures."));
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

        static byte[] FromBase64(string text)
        {
            try
            {
                if (!string.IsNullOrEmpty(text)) return Convert.FromBase64String(text);
            }
            catch (FormatException) { }
            throw new SigningException("request", T("The request is missing data or has invalid data."));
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
        internal static string Json(string text)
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

    /// A certificate and the authorities above it, as Windows finds and checks them (online:
    /// OCSP or CRL). Windows' own trusted authorities come first; when those don't lead
    /// anywhere, the ones on the EU Trusted Lists.
    sealed class AuthorityChain
    {
        const X509ChainStatusFlags ExplicitDistrust = (X509ChainStatusFlags)0x04000000; // not in .NET 4.5

        public readonly List<X509Certificate2> Certificates = new List<X509Certificate2>(); // the given one first
        public readonly bool ByEu;       // checked with the EU's authorities instead of Windows' own
        public readonly bool Complete;   // it reaches a root, or an authority on the EU's lists
        public readonly int RevokedAt = -1;
        readonly X509ChainStatusFlags seen;

        public bool Has(X509ChainStatusFlags flags)
        {
            return (seen & flags) != 0;
        }

        public bool Broken
        {
            get { return Has(X509ChainStatusFlags.NotSignatureValid | X509ChainStatusFlags.Cyclic); }
        }

        public bool Trusted
        {
            get { return Complete && !Broken && !Has(X509ChainStatusFlags.UntrustedRoot | ExplicitDistrust); }
        }

        public static AuthorityChain Find(X509Certificate2 cert, X509Certificate2Collection extra, DateTime time, int seconds)
        {
            AuthorityChain windows;
            var chain = new X509Chain();
            try
            {
                chain.ChainPolicy.RevocationMode = X509RevocationMode.Online;
                chain.ChainPolicy.RevocationFlag = X509RevocationFlag.ExcludeRoot;
                chain.ChainPolicy.UrlRetrievalTimeout = TimeSpan.FromSeconds(seconds);
                chain.ChainPolicy.ExtraStore.AddRange(extra);
                chain.ChainPolicy.VerificationTime = time;
                chain.Build(cert);
                windows = new AuthorityChain(chain, false);
            }
            finally
            {
                chain.Reset();
            }
            // What somebody told Windows to distrust stays distrusted.
            if (windows.Trusted || windows.RevokedAt >= 0 || windows.Has(ExplicitDistrust)) return windows;
            X509Chain other = EuAuthorities.Chain(cert, extra, time, seconds);
            if (other == null) return windows;
            try
            {
                var eu = new AuthorityChain(other, true);
                return eu.Trusted ? eu : windows;
            }
            finally
            {
                other.Reset();
            }
        }

        AuthorityChain(X509Chain chain, bool byEu)
        {
            ByEu = byEu;
            int count = chain.ChainElements.Count;
            for (int i = 0; i < count; i++)
            {
                X509ChainElement element = chain.ChainElements[i];
                Certificates.Add(element.Certificate);
                // The authority at the top isn't revoked: it's trusted or it isn't.
                if (i == count - 1 && (byEu ? i > 0 : SigningService.IsSelfIssued(element.Certificate))) continue;
                foreach (X509ChainStatus status in element.ChainElementStatus)
                {
                    if ((status.Status & X509ChainStatusFlags.Revoked) != 0 && RevokedAt < 0) RevokedAt = i;
                    seen |= status.Status;
                }
            }
            foreach (X509ChainStatus status in chain.ChainStatus) seen |= status.Status;
            if (count == 0 || Has(X509ChainStatusFlags.PartialChain)) return;
            X509Certificate2 top = Certificates[count - 1];
            Complete = byEu ? EuAuthorities.Approves(top, Certificates[0]) : SigningService.IsSelfIssued(top);
        }
    }

    /// The authorities the countries of the European Union have approved for signatures and
    /// timestamps (eIDAS): eu-authorities.txt, which update-eu-authorities.py writes. Windows
    /// doesn't know them all. They count in PDF Tool only: nothing is added to Windows.
    static class EuAuthorities
    {
        const string TimestampUse = "1.3.6.1.5.5.7.3.8";
        static readonly object LoadLock = new object();
        static bool loaded;
        static readonly X509Certificate2Collection certificates = new X509Certificate2Collection();
        static readonly Dictionary<string, bool> timestampOnly = new Dictionary<string, bool>(); // by thumbprint
        static IntPtr engine;

        public static X509Certificate2Collection Certificates
        {
            get { Load(); return certificates; }
        }

        /// Whether an authority is on the lists, for what this certificate does: one approved
        /// for timestamps doesn't vouch for people's signatures.
        public static bool Approves(X509Certificate2 authority, X509Certificate2 cert)
        {
            Load();
            bool onlyTimestamps;
            return timestampOnly.TryGetValue(authority.Thumbprint, out onlyTimestamps) && (!onlyTimestamps || MakesTimestamps(cert));
        }

        static bool MakesTimestamps(X509Certificate2 cert)
        {
            foreach (X509Extension extension in cert.Extensions)
            {
                var uses = extension as X509EnhancedKeyUsageExtension;
                if (uses == null) continue;
                foreach (Oid use in uses.EnhancedKeyUsages) if (use.Value == TimestampUse) return true;
            }
            return false;
        }

        /// The certificate's chain with these authorities as the only trusted ones, or null.
        public static X509Chain Chain(X509Certificate2 cert, X509Certificate2Collection extra, DateTime time, int seconds)
        {
            Load();
            if (engine == IntPtr.Zero) return null;
            IntPtr store = MemoryStore(extra);
            try
            {
                var options = new ChainOptions();
                options.Size = Marshal.SizeOf(typeof(ChainOptions));
                options.UrlTimeout = seconds * 1000;
                long when = time.ToFileTimeUtc();
                IntPtr context;
                if (!CertGetCertificateChain(engine, cert.Handle, ref when, store, ref options, CheckRevocationExceptRoot, IntPtr.Zero, out context)) return null;
                try { return new X509Chain(context); }
                finally { CertFreeCertificateChain(context); }
            }
            finally
            {
                CertCloseStore(store, 0);
            }
        }

        static void Load()
        {
            lock (LoadLock)
            {
                if (loaded) return;
                loaded = true;
                using (Stream file = Open())
                {
                    if (file == null) return;
                    using (var reader = new StreamReader(file, Encoding.ASCII))
                    {
                        string line;
                        while ((line = reader.ReadLine()) != null) // COUNTRY KIND CERTIFICATE
                        {
                            string[] parts = line.Split(' ');
                            if (line.StartsWith("#", StringComparison.Ordinal) || parts.Length != 3) continue;
                            var cert = new X509Certificate2(Convert.FromBase64String(parts[2]));
                            certificates.Add(cert);
                            timestampOnly[cert.Thumbprint] = parts[1] == "TSA/QTST";
                        }
                    }
                }
                var settings = new EngineSettings();
                settings.Size = Marshal.SizeOf(typeof(EngineSettings));
                settings.ExclusiveRoot = MemoryStore(certificates); // kept, like the engine, until the program ends
                settings.ExclusiveFlags = ExclusiveAllowsIntermediates;
                if (!CertCreateCertificateChainEngine(ref settings, out engine)) engine = IntPtr.Zero;
            }
        }

        /// The list inside the program or, when it runs from its source, the file.
        static Stream Open()
        {
            string path = Environment.GetEnvironmentVariable("PDFTOOL_EU_AUTHORITIES");
            return Assembly.GetExecutingAssembly().GetManifestResourceStream("PDFTool.eu-authorities.txt")
                ?? (string.IsNullOrEmpty(path) || !File.Exists(path) ? null : (Stream)File.OpenRead(path));
        }

        static IntPtr MemoryStore(X509Certificate2Collection certs)
        {
            IntPtr store = CertOpenStore((IntPtr)StoreInMemory, 0, IntPtr.Zero, 0, IntPtr.Zero);
            if (store == IntPtr.Zero) throw new CryptographicException(Marshal.GetLastWin32Error());
            foreach (X509Certificate2 cert in certs)
            {
                byte[] raw = cert.RawData;
                CertAddEncodedCertificateToStore(store, X509Encoding, raw, raw.Length, AddAlways, IntPtr.Zero);
            }
            return store;
        }

        const int StoreInMemory = 2;
        const int X509Encoding = 1;
        const int AddAlways = 4;
        const int ExclusiveAllowsIntermediates = 1;
        const int CheckRevocationExceptRoot = 0x40000000;

        [StructLayout(LayoutKind.Sequential)]
        struct EngineSettings // CERT_CHAIN_ENGINE_CONFIG
        {
            public int Size;
            public IntPtr RestrictedRoot, RestrictedTrust, RestrictedOther;
            public int AdditionalStores;
            public IntPtr AdditionalStoreList;
            public int Flags, UrlTimeout, MaximumCached, CycleModulus;
            public IntPtr ExclusiveRoot, ExclusiveTrustedPeople;
            public int ExclusiveFlags;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct UseList
        {
            public int Count;
            public IntPtr Items;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct UseMatch
        {
            public int Type;
            public UseList Uses;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct ChainOptions // CERT_CHAIN_PARA
        {
            public int Size;
            public UseMatch RequestedUsage, RequestedIssuancePolicy;
            public int UrlTimeout;
            public int CheckFreshness, Freshness;
            public IntPtr CacheResync, StrongSign;
            public int StrongSignFlags;
        }

        [DllImport("crypt32.dll", SetLastError = true)]
        static extern bool CertCreateCertificateChainEngine(ref EngineSettings settings, out IntPtr engine);

        [DllImport("crypt32.dll", SetLastError = true)]
        static extern bool CertGetCertificateChain(IntPtr engine, IntPtr cert, ref long time, IntPtr store, ref ChainOptions options, int flags, IntPtr reserved, out IntPtr chain);

        [DllImport("crypt32.dll")]
        static extern void CertFreeCertificateChain(IntPtr chain);

        [DllImport("crypt32.dll", SetLastError = true)]
        static extern IntPtr CertOpenStore(IntPtr provider, int encoding, IntPtr handle, int flags, IntPtr parameter);

        [DllImport("crypt32.dll")]
        static extern bool CertCloseStore(IntPtr store, int flags);

        [DllImport("crypt32.dll", SetLastError = true)]
        static extern bool CertAddEncodedCertificateToStore(IntPtr store, int encoding, byte[] data, int length, int disposition, IntPtr added);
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
        internal static void IssuerAndSerial(byte[] cert, out byte[] issuer, out byte[] serial)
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
                throw new SigningService.SigningException("timestamp", SigningService.T("The timestamp server's address isn't a web address (http:// or https://)."));
            var nonce = new byte[8];
            using (var random = RandomNumberGenerator.Create()) random.GetBytes(nonce);
            nonce[0] = (byte)((nonce[0] & 0x7f) | 0x01);
            byte[] request = Der.Sequence(
                Der.Integer(1),
                Der.Sequence(Der.Sequence(Der.Oid(Cms.Sha256)), Der.OctetString(hash)),
                Der.UnsignedInteger(nonce),
                Der.Boolean(true)); // certReq: include the authority's certificate in the token

            string server = uri.Host;
            byte[] reply;
            try
            {
                reply = Http.Post(uri, "application/timestamp-query", "application/timestamp-reply", request, 1 << 20);
            }
            catch (WebException ex)
            {
                var answer = ex.Response as HttpWebResponse;
                if (answer != null)
                {
                    int code = (int)answer.StatusCode;
                    answer.Close();
                    throw new SigningService.SigningException("timestamp", SigningService.T("The timestamp server {0} turned the request down (HTTP error {1}). Check its address.", server, code));
                }
                throw new SigningService.SigningException("timestamp", SigningService.T("The timestamp server {0} couldn't be reached: {1}", server, ex.Message));
            }
            catch (IOException ex)
            {
                throw new SigningService.SigningException("timestamp", SigningService.T("The timestamp server {0} couldn't be reached: {1}", server, ex.Message));
            }
            try
            {
                return Token(reply, hash, nonce, server);
            }
            catch (FormatException)
            {
                throw new SigningService.SigningException("timestamp", SigningService.T("The timestamp server {0} sent an answer that isn't a timestamp.", server));
            }
            catch (CryptographicException)
            {
                throw new SigningService.SigningException("timestamp", SigningService.T("The timestamp server {0} sent a timestamp that isn't validly signed.", server));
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
                throw new SigningService.SigningException("timestamp", SigningService.T("The timestamp server {0} refused to timestamp the signature (status {1}).", server, status));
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
                throw new SigningService.SigningException("timestamp", SigningService.T("The timestamp server {0} timestamped something other than this signature.", server));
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
            throw new SigningService.SigningException("timestamp", SigningService.T("The timestamp server {0} answered a different request.", server));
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

    /// Small HTTP requests to certification authorities and timestamp servers.
    static class Http
    {
        public static byte[] Post(Uri uri, string contentType, string accept, byte[] body, int limit)
        {
            HttpWebRequest request = Create(uri);
            request.Method = "POST";
            request.ContentType = contentType;
            request.Accept = accept;
            request.ContentLength = body.Length;
            using (Stream stream = request.GetRequestStream()) stream.Write(body, 0, body.Length);
            return Read(request, limit);
        }

        public static byte[] Get(Uri uri, int limit)
        {
            return Read(Create(uri), limit);
        }

        static HttpWebRequest Create(Uri uri)
        {
            // Programs built without a target framework default to old TLS versions; https servers need 1.2.
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            var request = (HttpWebRequest)WebRequest.Create(uri);
            request.UserAgent = "PDF Tool";
            request.Timeout = 20000;
            request.ReadWriteTimeout = 20000;
            return request;
        }

        static byte[] Read(HttpWebRequest request, int limit)
        {
            using (var response = (HttpWebResponse)request.GetResponse())
            using (Stream stream = response.GetResponseStream())
            using (var buffer = new MemoryStream())
            {
                var chunk = new byte[16384];
                int n;
                while ((n = stream.Read(chunk, 0, chunk.Length)) > 0)
                {
                    buffer.Write(chunk, 0, n);
                    if (buffer.Length > limit) throw new IOException("Its answer is too large.");
                }
                return buffer.ToArray();
            }
        }
    }

    /// Where a certificate's issuer publishes whether it has been revoked.
    static class Urls
    {
        /// The OCSP services (authority information access, id-ad-ocsp).
        public static List<string> Ocsp(X509Certificate2 cert)
        {
            return Access(cert, "1.3.6.1.5.5.7.48.1");
        }

        /// Where the issuer's own certificate can be downloaded (id-ad-caIssuers).
        public static List<string> CaIssuers(X509Certificate2 cert)
        {
            return Access(cert, "1.3.6.1.5.5.7.48.2");
        }

        static List<string> Access(X509Certificate2 cert, string method)
        {
            var urls = new List<string>();
            X509Extension ext = cert.Extensions["1.3.6.1.5.5.7.1.1"];
            if (ext == null) return urls;
            byte[] ocsp = Der.Oid(method);
            try
            {
                byte[] raw = ext.RawData;
                byte tag;
                int start, length;
                Der.Read(raw, 0, out tag, out start, out length);
                for (int pos = start; pos < start + length;)
                {
                    int itemStart, itemLength;
                    int next = Der.Read(raw, pos, out tag, out itemStart, out itemLength); // AccessDescription
                    int methodStart, methodLength, nameStart, nameLength;
                    int afterMethod = Der.Read(raw, itemStart, out tag, out methodStart, out methodLength);
                    bool isOcsp = SameBytes(Der.Slice(raw, itemStart, afterMethod), ocsp);
                    Der.Read(raw, afterMethod, out tag, out nameStart, out nameLength);
                    if (isOcsp && tag == 0x86) Add(urls, Encoding.ASCII.GetString(raw, nameStart, nameLength));
                    pos = next;
                }
            }
            catch (FormatException) { }
            return urls;
        }

        /// The web addresses of its CRL distribution points.
        public static List<string> Crl(X509Certificate2 cert)
        {
            var urls = new List<string>();
            X509Extension ext = cert.Extensions["2.5.29.31"];
            if (ext == null) return urls;
            try
            {
                Collect(ext.RawData, 0, ext.RawData.Length, urls, 0);
            }
            catch (FormatException) { }
            return urls;
        }

        static void Collect(byte[] data, int start, int end, List<string> urls, int depth)
        {
            for (int pos = start; pos < end;)
            {
                byte tag;
                int contentStart, contentLength;
                int next = Der.Read(data, pos, out tag, out contentStart, out contentLength);
                if (tag == 0x86) Add(urls, Encoding.ASCII.GetString(data, contentStart, contentLength));
                else if ((tag & 0x20) != 0 && depth < 8) Collect(data, contentStart, contentStart + contentLength, urls, depth + 1);
                pos = next;
            }
        }

        static void Add(List<string> urls, string url)
        {
            // Only web addresses: LDAP directories aren't reachable from most places.
            if (url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || url.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                if (!urls.Contains(url)) urls.Add(url);
        }

        internal static bool SameBytes(byte[] a, byte[] b)
        {
            if (a.Length != b.Length) return false;
            for (int i = 0; i < a.Length; i++) if (a[i] != b[i]) return false;
            return true;
        }
    }

    /// Online Certificate Status Protocol (RFC 6960) requests.
    static class Ocsp
    {
        /// Ask the issuer's OCSP service about the certificate. Returns its whole answer
        /// (an OCSPResponse, as a PDF's DSS stores it) and sets status: 0 good, 1 revoked
        /// (then revokedAt), 2 unknown, -1 no answer.
        public static byte[] Fetch(X509Certificate2 cert, X509Certificate2 issuer, out int status, out DateTime revokedAt)
        {
            status = -1;
            revokedAt = DateTime.MinValue;
            byte[] issuerName, serial;
            Cms.IssuerAndSerial(cert.RawData, out issuerName, out serial);
            byte[] nameHash, keyHash;
            using (var sha1 = SHA1.Create())
            {
                nameHash = sha1.ComputeHash(issuerName);
                keyHash = sha1.ComputeHash(issuer.GetPublicKey());
            }
            byte[] certId = Der.Sequence(Der.Sequence(Der.Oid("1.3.14.3.2.26"), Der.Null), Der.OctetString(nameHash), Der.OctetString(keyHash), serial);
            byte[] request = Der.Sequence(Der.Sequence(Der.Sequence(Der.Sequence(certId)))); // OCSPRequest { TBSRequest { requestList { Request { CertID } } } }

            foreach (string url in Urls.Ocsp(cert))
            {
                try
                {
                    byte[] reply = Http.Post(new Uri(url), "application/ocsp-request", "application/ocsp-response", request, 1 << 20);
                    DateTime date;
                    int answer = Status(reply, serial, out date);
                    if (answer == 0 || answer == 1)
                    {
                        status = answer;
                        revokedAt = date;
                        return reply;
                    }
                    if (answer == 2) status = 2;
                }
                catch (WebException) { }
                catch (IOException) { }
                catch (FormatException) { }
            }
            return null;
        }

        /// The certificate's status in an OCSPResponse: 0 good, 1 revoked, 2 unknown, -1 not answered.
        static int Status(byte[] reply, byte[] serial, out DateTime revokedAt)
        {
            revokedAt = DateTime.MinValue;
            byte tag;
            int start, length, pos;
            Der.Read(reply, 0, out tag, out start, out length);                 // OCSPResponse
            int end = start + length;
            int valueStart, valueLength;
            pos = Der.Read(reply, start, out tag, out valueStart, out valueLength); // responseStatus
            if (tag != 0x0A || valueLength != 1 || reply[valueStart] != 0 || pos >= end) return -1;
            Der.Read(reply, pos, out tag, out start, out length);               // [0] responseBytes
            Der.Read(reply, start, out tag, out start, out length);             // ResponseBytes
            pos = Der.Read(reply, start, out tag, out valueStart, out valueLength); // responseType
            Der.Read(reply, pos, out tag, out start, out length);               // response OCTET STRING
            Der.Read(reply, start, out tag, out start, out length);             // BasicOCSPResponse
            Der.Read(reply, start, out tag, out start, out length);             // ResponseData
            int dataEnd = start + length;
            pos = start;
            pos = Skip(reply, pos, 0xA0);                                       // [0] version
            pos = Der.Read(reply, pos, out tag, out valueStart, out valueLength); // responderID
            pos = Der.Read(reply, pos, out tag, out valueStart, out valueLength); // producedAt
            Der.Read(reply, pos, out tag, out start, out length);               // responses
            int serialStart, serialLength;
            byte serialTag;
            Der.Read(serial, 0, out serialTag, out serialStart, out serialLength);
            for (int item = start; item < start + length;)
            {
                int itemStart, itemLength;
                int nextItem = Der.Read(reply, item, out tag, out itemStart, out itemLength); // SingleResponse
                int idStart, idLength;
                int afterId = Der.Read(reply, itemStart, out tag, out idStart, out idLength); // CertID
                int p = Der.Read(reply, idStart, out tag, out valueStart, out valueLength);  // hashAlgorithm
                p = Der.Read(reply, p, out tag, out valueStart, out valueLength);            // issuerNameHash
                p = Der.Read(reply, p, out tag, out valueStart, out valueLength);            // issuerKeyHash
                Der.Read(reply, p, out tag, out valueStart, out valueLength);                // serialNumber
                bool ours = valueLength == serialLength;
                for (int i = 0; ours && i < valueLength; i++) ours = reply[valueStart + i] == serial[serialStart + i];
                if (ours)
                {
                    int statusStart, statusLength;
                    Der.Read(reply, afterId, out tag, out statusStart, out statusLength);     // certStatus
                    if (tag == 0x80) return 0;
                    if (tag == 0xA1)
                    {
                        Der.Read(reply, statusStart, out tag, out valueStart, out valueLength); // revocationTime
                        revokedAt = GeneralizedTime(Encoding.ASCII.GetString(reply, valueStart, valueLength));
                        return 1;
                    }
                    return 2;
                }
                item = nextItem;
            }
            return -1;
        }

        static int Skip(byte[] data, int pos, byte optionalTag)
        {
            if (data[pos] != optionalTag) return pos;
            byte tag;
            int start, length;
            return Der.Read(data, pos, out tag, out start, out length);
        }

        static DateTime GeneralizedTime(string text)
        {
            string plain = text.TrimEnd('Z');
            int dot = plain.IndexOf('.');
            if (dot >= 0) plain = plain.Substring(0, dot);
            return DateTime.SpecifyKind(DateTime.ParseExact(plain, "yyyyMMddHHmmss", CultureInfo.InvariantCulture), DateTimeKind.Utc);
        }
    }

    /// The certificates and revocation answers that let a signature be checked years
    /// later, when the issuers may no longer answer (PAdES baseline B-LT).
    static class Validation
    {
        const string TimestampTokenAttribute = "1.2.840.113549.1.9.16.2.14";

        /// For a CMS signature: its signer's certificates up to the root, and those of the
        /// timestamp authority that timestamped it, each with an OCSP answer or a CRL.
        /// Replies {"certs":[...],"ocsps":[...],"crls":[...],"missing":[...]} (base64 DER).
        public static string Collect(byte[] cms)
        {
            var found = new Found();
            var signed = new SignedCms();
            signed.Decode(cms);
            SignerInfo signer = signed.SignerInfos[0];
            Add(found, signer.Certificate, signed.Certificates);
            foreach (CryptographicAttributeObject attribute in signer.UnsignedAttributes)
            {
                if (attribute.Oid.Value != TimestampTokenAttribute) continue;
                foreach (AsnEncodedData value in attribute.Values)
                {
                    var token = new SignedCms();
                    token.Decode(value.RawData);
                    Add(found, token.SignerInfos[0].Certificate, token.Certificates);
                }
            }
            return "{\"certs\":" + List(found.Certs) + ",\"ocsps\":" + List(found.Ocsps) + ",\"crls\":" + List(found.Crls)
                + ",\"missing\":[" + string.Join(",", found.Missing.ConvertAll(SigningService.Json)) + "]}";
        }

        sealed class Found
        {
            public readonly List<byte[]> Certs = new List<byte[]>();
            public readonly List<byte[]> Ocsps = new List<byte[]>();
            public readonly List<byte[]> Crls = new List<byte[]>();
            public readonly List<string> Missing = new List<string>();
            public readonly HashSet<string> Seen = new HashSet<string>();
        }

        static void Add(Found found, X509Certificate2 cert, X509Certificate2Collection extra)
        {
            if (cert == null) return;
            List<X509Certificate2> chain = SigningService.FullChain(cert, extra);
            // Authorities missing from the signature and from Windows: download them, as validators would.
            for (int depth = 0; depth < 4 && !SigningService.IsSelfIssued(chain[chain.Count - 1]); depth++)
            {
                X509Certificate2 issuer = DownloadIssuer(chain[chain.Count - 1]);
                if (issuer == null) break;
                chain.Add(issuer);
            }
            for (int i = 0; i < chain.Count; i++)
            {
                X509Certificate2 current = chain[i];
                if (!found.Seen.Add(current.Thumbprint)) continue;
                found.Certs.Add(current.RawData);
                if (SigningService.IsSelfIssued(current)) continue; // a root: trusted or not, never revoked
                X509Certificate2 issuer = i + 1 < chain.Count ? chain[i + 1] : null;
                int status = -1;
                DateTime revokedAt;
                byte[] ocsp = issuer != null ? Ocsp.Fetch(current, issuer, out status, out revokedAt) : null;
                if (ocsp != null)
                {
                    found.Ocsps.Add(ocsp);
                    continue;
                }
                byte[] crl = Crl(current);
                if (crl != null)
                {
                    bool known = false;
                    foreach (byte[] other in found.Crls) known |= Urls.SameBytes(other, crl);
                    if (!known) found.Crls.Add(crl);
                    continue;
                }
                found.Missing.Add(current.GetNameInfo(X509NameType.SimpleName, false));
            }
        }

        static X509Certificate2 DownloadIssuer(X509Certificate2 cert)
        {
            foreach (string url in Urls.CaIssuers(cert))
            {
                try
                {
                    byte[] data = Http.Get(new Uri(url), 1 << 20);
                    var found = new X509Certificate2Collection();
                    found.Import(data); // a certificate, or a PKCS #7 bundle of them
                    foreach (X509Certificate2 candidate in found)
                        if (Urls.SameBytes(candidate.SubjectName.RawData, cert.IssuerName.RawData)) return candidate;
                }
                catch (WebException) { }
                catch (IOException) { }
                catch (FormatException) { }
                catch (CryptographicException) { }
            }
            return null;
        }

        /// When the certificate was revoked, as its CRL says.
        public static bool RevocationDate(X509Certificate2 cert, out DateTime date)
        {
            date = DateTime.MinValue;
            byte[] crl = Crl(cert);
            if (crl == null) return false;
            byte[] issuer, serial;
            Cms.IssuerAndSerial(cert.RawData, out issuer, out serial);
            try
            {
                byte tag;
                int start, length, valueStart, valueLength;
                Der.Read(crl, 0, out tag, out start, out length);                          // CertificateList
                Der.Read(crl, start, out tag, out start, out length);                      // TBSCertList
                int end = start + length;
                int pos = start;
                if (crl[pos] == 0x02) pos = Der.Read(crl, pos, out tag, out valueStart, out valueLength); // version
                pos = Der.Read(crl, pos, out tag, out valueStart, out valueLength);       // signature
                pos = Der.Read(crl, pos, out tag, out valueStart, out valueLength);       // issuer
                pos = Der.Read(crl, pos, out tag, out valueStart, out valueLength);       // thisUpdate
                if (pos < end && (crl[pos] == 0x17 || crl[pos] == 0x18)) pos = Der.Read(crl, pos, out tag, out valueStart, out valueLength); // nextUpdate
                if (pos >= end || crl[pos] != 0x30) return false;                          // no revoked certificates
                Der.Read(crl, pos, out tag, out start, out length);
                for (int item = start; item < start + length;)
                {
                    int entryStart, entryLength;
                    int next = Der.Read(crl, item, out tag, out entryStart, out entryLength);
                    int afterSerial = Der.Read(crl, entryStart, out tag, out valueStart, out valueLength);
                    if (Urls.SameBytes(Der.Slice(crl, entryStart, afterSerial), serial))
                    {
                        Der.Read(crl, afterSerial, out tag, out valueStart, out valueLength);
                        string text = Encoding.ASCII.GetString(crl, valueStart, valueLength).TrimEnd('Z');
                        string format = tag == 0x17 ? "yyMMddHHmmss" : "yyyyMMddHHmmss";
                        int dot = text.IndexOf('.');
                        if (dot >= 0) text = text.Substring(0, dot);
                        date = DateTime.SpecifyKind(DateTime.ParseExact(text, format, CultureInfo.InvariantCulture), DateTimeKind.Utc);
                        return true;
                    }
                    item = next;
                }
            }
            catch (FormatException) { }
            return false;
        }

        /// The certificate's CRL, from the first of its distribution points that answers.
        static byte[] Crl(X509Certificate2 cert)
        {
            foreach (string url in Urls.Crl(cert))
            {
                try
                {
                    byte[] data = Http.Get(new Uri(url), 16 << 20);
                    string text = data.Length > 10 ? Encoding.ASCII.GetString(data, 0, 10) : "";
                    if (text.StartsWith("-----BEGIN"))
                    {
                        string pem = Encoding.ASCII.GetString(data);
                        int from = pem.IndexOf('\n'), to = pem.IndexOf("-----END", StringComparison.Ordinal);
                        if (from > 0 && to > from) data = Convert.FromBase64String(pem.Substring(from, to - from).Replace("\r", "").Replace("\n", ""));
                    }
                    if (data.Length > 0 && data[0] == 0x30) return data;
                }
                catch (WebException) { }
                catch (IOException) { }
                catch (FormatException) { }
            }
            return null;
        }

        static string List(List<byte[]> items)
        {
            var parts = new List<string>();
            foreach (byte[] item in items) parts.Add("\"" + Convert.ToBase64String(item) + "\"");
            return "[" + string.Join(",", parts) + "]";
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
