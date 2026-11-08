export type { CertificateFacts, CrlFacts, SecretFormat } from "./facts";
export {
  classifySecret,
  daysUntilExpiry,
  expiresWithinDays,
  formatDaysRemaining,
  isExpired,
} from "./facts";
export type { PemBlockTag } from "./pem";
export {
  isNonCertificatePem,
  parseDerCertificate,
  parsePemCertificate,
  parsePemCrl,
  PemCertificateFormatError,
  PemCrlFormatError,
  pemToDer,
  splitPemBlocks,
} from "./pem";
export {
  CERTIFICATE_REQUEST_REF_NAME,
  csrMemberSecretIds,
  isCsrContainer,
  PRIVATE_KEY_REF_NAME,
} from "./pending";
export type { Pkcs12Contents } from "./pkcs12";
export { buildPkcs12, parsePkcs12, Pkcs12PasswordProtectedError } from "./pkcs12";
export { PrivateKeyFormatError, privateKeyPemToPkcs8Der } from "./private-key"; // gitleaks:allow — re-export path only, no key material
export type { CsrFacts, CsrKeyType, GeneratedCsr, GeneratedSelfSigned } from "./csr";
export { generateCsr, generateSelfSigned, parseCsrFacts } from "./csr";
