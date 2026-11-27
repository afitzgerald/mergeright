param([Parameter(Mandatory)][string]$File)

$ErrorActionPreference = 'Stop'
$certificate = Get-Item "Cert:\CurrentUser\My\$env:MERGERIGHT_WINDOWS_SIGN_THUMBPRINT"
$signature = Set-AuthenticodeSignature -LiteralPath $File -Certificate $certificate -HashAlgorithm SHA256
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ne $certificate.Thumbprint) {
    throw "Signing $File failed: $($signature.StatusMessage)"
}
