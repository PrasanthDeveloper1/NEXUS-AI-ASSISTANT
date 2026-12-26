# Explicit UAC-prompting helper for optional Administrator-only Windows workflows
# (e.g., System Restore Point or Windows Defender Quick Scan after user confirms in UI).
# Never bypasses UAC: Windows prompts the user interactively via -Verb RunAs.
param(
  [Parameter(Mandatory=$true)][string]$Command,
  [string]$Arguments = ''
)
$ErrorActionPreference = 'Stop'
$proc = if ([string]::IsNullOrWhiteSpace($Arguments)) {
  Start-Process -FilePath $Command -Verb RunAs -Wait -PassThru
} else {
  Start-Process -FilePath $Command -ArgumentList $Arguments -Verb RunAs -Wait -PassThru
}
exit $proc.ExitCode
