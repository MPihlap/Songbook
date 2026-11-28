<#
.SYNOPSIS
  Deploys Songbook to Google Cloud Run (SQLite + Litestream backup to Cloud Storage).

.DESCRIPTION
  Safe to re-run: each step only creates what is missing. The first run asks for the band
  password and stores it in Secret Manager. Requires the gcloud CLI, logged in (`gcloud auth login`),
  and a project with billing enabled.

.EXAMPLE
  .\deploy\deploy.ps1 -ProjectId my-band-project
  .\deploy\deploy.ps1 -ProjectId my-band-project -NewPassword     # change the band password
#>
param(
  [Parameter(Mandatory = $true)][string]$ProjectId,
  [string]$Region = 'europe-north1',
  [string]$Service = 'songbook',
  [string]$Bucket = '',
  [switch]$NewPassword
)

$ErrorActionPreference = 'Stop'
if (-not $Bucket) { $Bucket = "$ProjectId-songbook-db" }
$SecretName = 'songbook-password'
$SaName = 'songbook-run'
$SaEmail = "$SaName@$ProjectId.iam.gserviceaccount.com"

function Invoke-Gcloud {
  & gcloud @args
  if ($LASTEXITCODE -ne 0) { throw "gcloud $($args -join ' ') failed (exit $LASTEXITCODE)" }
}
function Test-Gcloud {
  # True if the gcloud command succeeds; output is discarded (used for "does it exist?" checks).
  $old = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  & gcloud @args *> $null
  $ok = ($LASTEXITCODE -eq 0)
  $ErrorActionPreference = $old
  return $ok
}
function Step($text) { Write-Host "`n==> $text" -ForegroundColor Cyan }

if (-not (Get-Command gcloud -ErrorAction SilentlyContinue)) {
  throw 'gcloud CLI not found. Install it from https://cloud.google.com/sdk/docs/install and run "gcloud auth login".'
}

Step "Using project $ProjectId, region $Region"
Invoke-Gcloud config set project $ProjectId --quiet

Step 'Enabling APIs (first run takes a minute)'
Invoke-Gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com `
  secretmanager.googleapis.com storage.googleapis.com iam.googleapis.com

Step 'Allowing Cloud Build to build from source'
# Source deploys build with the project's default compute service account. Newer projects no longer
# give it broad permissions, so grant the Cloud Run Builder role (read sources, push image, write logs).
$projectNumber = (& gcloud projects describe $ProjectId --format 'value(projectNumber)')
if ($LASTEXITCODE -ne 0 -or -not $projectNumber) { throw 'Could not read the project number.' }
$buildSa = "$projectNumber-compute@developer.gserviceaccount.com"
Invoke-Gcloud projects add-iam-policy-binding $ProjectId "--member=serviceAccount:$buildSa" '--role=roles/run.builder' --condition=None --quiet | Out-Null
Write-Host "granted roles/run.builder to $buildSa (new permissions can take a minute to apply)"

Step "Bucket gs://$Bucket for the database backup"
if (-not (Test-Gcloud storage buckets describe "gs://$Bucket")) {
  Invoke-Gcloud storage buckets create "gs://$Bucket" --location=$Region --uniform-bucket-level-access --public-access-prevention
  # Keep overwritten/deleted backup files for 30 days as an extra safety net.
  Invoke-Gcloud storage buckets update "gs://$Bucket" --versioning
  $lifecycle = Join-Path $env:TEMP 'songbook-lifecycle.json'
  [IO.File]::WriteAllText($lifecycle, '{"rule":[{"action":{"type":"Delete"},"condition":{"daysSinceNoncurrentTime":30}}]}')
  Invoke-Gcloud storage buckets update "gs://$Bucket" "--lifecycle-file=$lifecycle"
  Remove-Item $lifecycle
} else { Write-Host 'exists' }

Step "Service account $SaEmail"
if (-not (Test-Gcloud iam service-accounts describe $SaEmail)) {
  Invoke-Gcloud iam service-accounts create $SaName --display-name 'Songbook Cloud Run'
} else { Write-Host 'exists' }
Invoke-Gcloud storage buckets add-iam-policy-binding "gs://$Bucket" "--member=serviceAccount:$SaEmail" '--role=roles/storage.objectAdmin' --quiet | Out-Null

Step "Band password (Secret Manager: $SecretName)"
$secretExists = Test-Gcloud secrets describe $SecretName
if (-not $secretExists -or $NewPassword) {
  $secure = Read-Host -AsSecureString 'Band password'
  $plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
  if ($plain.Length -lt 8) { throw 'Use at least 8 characters.' }
  $tmp = Join-Path $env:TEMP 'songbook-pw.txt'
  [IO.File]::WriteAllText($tmp, $plain)
  try {
    if ($secretExists) { Invoke-Gcloud secrets versions add $SecretName "--data-file=$tmp" }
    else { Invoke-Gcloud secrets create $SecretName "--data-file=$tmp" --replication-policy=automatic }
  } finally { Remove-Item $tmp -ErrorAction SilentlyContinue }
} else { Write-Host 'exists (use -NewPassword to change it)' }
Invoke-Gcloud secrets add-iam-policy-binding $SecretName "--member=serviceAccount:$SaEmail" '--role=roles/secretmanager.secretAccessor' --quiet | Out-Null

Step 'Building and deploying (Cloud Build, a few minutes)'
Push-Location (Join-Path $PSScriptRoot '..')
try {
  # max-instances 1: SQLite + Litestream must have exactly one writer.
  # no-cpu-throttling: Litestream keeps syncing in the background between requests.
  Invoke-Gcloud run deploy $Service --source . --region $Region --service-account $SaEmail `
    --max-instances 1 --min-instances 0 --cpu 1 --memory 512Mi --no-cpu-throttling `
    --execution-environment gen2 --port 8080 --allow-unauthenticated `
    --set-env-vars "LITESTREAM_BUCKET=$Bucket" `
    --set-secrets "SONGBOOK_PASSWORD=${SecretName}:latest" --quiet
} finally { Pop-Location }

Step 'Making the app reachable (the band password protects it)'
# --allow-unauthenticated only warns if it can't add allUsers (e.g. an organization policy restricting
# sharing to your domain). Check, and fall back to turning off Cloud Run's Google-account check.
$policy = (& gcloud run services get-iam-policy $Service --region $Region --format json) -join "`n"
if ($policy -match '"allUsers"') {
  Write-Host 'public access is set'
} elseif (Test-Gcloud run services add-iam-policy-binding $Service --region $Region --member=allUsers --role=roles/run.invoker) {
  Write-Host 'public access granted'
} else {
  Write-Host 'allUsers is blocked (likely an organization policy); disabling the invoker IAM check instead'
  Invoke-Gcloud run services update $Service --region $Region --no-invoker-iam-check --quiet
}

$url = (& gcloud run services describe $Service --region $Region --format 'value(status.url)')
Write-Host "`nSongbook is live at $url" -ForegroundColor Green
Write-Host 'First time? Move your songs over: local app -> Settings & backup -> Download backup,'
Write-Host "then $url -> Settings & backup -> Restore from file."
