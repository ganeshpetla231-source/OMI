$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $projectRoot '.env'
if (-not (Test-Path -LiteralPath $envFile)) {
  throw 'Missing project .env. Run setup.bat to create it from .env.example.'
}

$settings = @{}
foreach ($line in Get-Content -LiteralPath $envFile) {
  if ($line -match '^\s*([^#=]+?)\s*=\s*(.*?)\s*$') {
    $settings[$matches[1]] = $matches[2]
  }
}

function Get-Setting([string]$Name) {
  if (-not $settings.ContainsKey($Name) -or [string]::IsNullOrWhiteSpace($settings[$Name])) {
    throw "Required setting $Name is missing from .env."
  }
  return $settings[$Name]
}

function Download-VerifiedFile(
  [string]$Url,
  [string]$Destination,
  [string]$ExpectedSha256,
  [long]$ExpectedLength
) {
  $directory = Split-Path -Parent $Destination
  New-Item -ItemType Directory -Force -Path $directory | Out-Null

  if (Test-Path -LiteralPath $Destination) {
    $existing = Get-Item -LiteralPath $Destination
    $existingHash = (Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($existing.Length -eq $ExpectedLength -and $existingHash -eq $ExpectedSha256.ToLowerInvariant()) {
      Write-Host "Verified existing file: $Destination"
      return
    }
    throw "Existing file failed size/hash verification: $Destination"
  }

  Write-Host "Downloading $Url"
  & curl.exe --fail --location --retry 3 --output $Destination $Url
  if ($LASTEXITCODE -ne 0) {
    throw "Download failed ($LASTEXITCODE): $Url"
  }

  $downloaded = Get-Item -LiteralPath $Destination
  $downloadedHash = (Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($downloaded.Length -ne $ExpectedLength -or $downloadedHash -ne $ExpectedSha256.ToLowerInvariant()) {
    throw "Downloaded file failed size/hash verification: $Destination"
  }
  Write-Host "Verified download: $Destination ($($downloaded.Length) bytes)"
}

$runtime = Join-Path $projectRoot 'runtime'
$cache = Join-Path $runtime 'downloads'
$whisperDir = Join-Path $runtime 'whisper'
$modelDir = Join-Path $runtime 'models'
$voiceDir = Join-Path $runtime 'voices'
$tessdataDir = Join-Path $projectRoot 'client\public\assets\tessdata'
New-Item -ItemType Directory -Force -Path $cache, $whisperDir, $modelDir, $voiceDir, $tessdataDir | Out-Null

$whisperZip = Join-Path $cache 'whisper-bin-x64.zip'
Download-VerifiedFile `
  (Get-Setting 'WHISPER_BINARY_URL') `
  $whisperZip `
  (Get-Setting 'WHISPER_BINARY_SHA256') `
  9168428

$whisperExecutable = Join-Path $projectRoot (Get-Setting 'WHISPER_EXECUTABLE')
if (-not (Test-Path -LiteralPath $whisperExecutable)) {
  $extractDir = Join-Path $cache 'whisper-extracted'
  New-Item -ItemType Directory -Force -Path $extractDir | Out-Null
  Expand-Archive -LiteralPath $whisperZip -DestinationPath $extractDir -Force
  $foundExecutable = Get-ChildItem -LiteralPath $extractDir -Filter 'whisper-cli.exe' -Recurse |
    Select-Object -First 1
  if (-not $foundExecutable) {
    throw 'The verified Whisper archive did not contain whisper-cli.exe.'
  }
  Copy-Item -LiteralPath $foundExecutable.FullName -Destination $whisperExecutable
  Get-ChildItem -LiteralPath $foundExecutable.DirectoryName -File |
    Where-Object { $_.Extension -eq '.dll' } |
    Copy-Item -Destination $whisperDir -Force
}

$whisperModel = Join-Path $projectRoot (Get-Setting 'WHISPER_MODEL')
Download-VerifiedFile `
  (Get-Setting 'WHISPER_MODEL_URL') `
  $whisperModel `
  (Get-Setting 'WHISPER_MODEL_SHA256') `
  147951465

$voiceModel = Join-Path $projectRoot (Get-Setting 'PIPER_VOICE_MODEL')
Download-VerifiedFile `
  (Get-Setting 'PIPER_VOICE_URL') `
  $voiceModel `
  (Get-Setting 'PIPER_VOICE_SHA256') `
  63531379

$voiceConfig = Join-Path $projectRoot (Get-Setting 'PIPER_VOICE_CONFIG')
if (-not (Test-Path -LiteralPath $voiceConfig)) {
  & curl.exe --fail --location --retry 3 --output $voiceConfig (Get-Setting 'PIPER_VOICE_CONFIG_URL')
  if ($LASTEXITCODE -ne 0) {
    throw "Piper voice config download failed ($LASTEXITCODE)."
  }
  if ((Get-Item -LiteralPath $voiceConfig).Length -lt 1000) {
    throw 'Downloaded Piper voice config is unexpectedly small.'
  }
}
& node -e "JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'))" $voiceConfig
if ($LASTEXITCODE -ne 0) {
  throw 'Piper voice config is not valid JSON.'
}

$telRaw = Join-Path $cache 'tel.traineddata'
$telGzip = Join-Path $tessdataDir 'tel.traineddata.gz'
if (-not (Test-Path -LiteralPath $telGzip)) {
  & curl.exe --fail --location --retry 3 --output $telRaw (Get-Setting 'TESSDATA_TEL_URL')
  if ($LASTEXITCODE -ne 0) {
    throw "Telugu OCR data download failed ($LASTEXITCODE)."
  }
  if ((Get-Item -LiteralPath $telRaw).Length -ne 2769654) {
    throw 'Downloaded Telugu OCR data failed size verification.'
  }
  $inputStream = [System.IO.File]::OpenRead($telRaw)
  $outputStream = [System.IO.File]::Create($telGzip)
  try {
    $gzipStream = New-Object System.IO.Compression.GZipStream(
      $outputStream,
      [System.IO.Compression.CompressionMode]::Compress
    )
    try {
      $inputStream.CopyTo($gzipStream)
    } finally {
      $gzipStream.Dispose()
    }
  } finally {
    $inputStream.Dispose()
    $outputStream.Dispose()
  }
}

$python = Get-Command python -ErrorAction SilentlyContinue
if (-not $python) {
  throw 'Python is required for the local Piper runtime. Run setup.bat again after installing Python.'
}
$venv = Join-Path $runtime 'piper-venv'
$venvPython = Join-Path $venv 'Scripts\python.exe'
if (-not (Test-Path -LiteralPath $venvPython)) {
  & $python.Source -m venv $venv
  if ($LASTEXITCODE -ne 0) {
    throw "Could not create the Piper virtual environment ($LASTEXITCODE)."
  }
}
$pip = Join-Path $venv 'Scripts\pip.exe'
& $pip install --disable-pip-version-check --index-url (Get-Setting 'PIP_INDEX_URL') (Get-Setting 'PIPER_PACKAGE')
if ($LASTEXITCODE -ne 0) {
  throw "Piper installation failed ($LASTEXITCODE)."
}

$piperExecutable = Join-Path $projectRoot (Get-Setting 'PIPER_EXECUTABLE')
if (-not (Test-Path -LiteralPath $piperExecutable)) {
  throw "Piper executable was not installed at: $piperExecutable"
}
& $piperExecutable --help | Out-Null
if ($LASTEXITCODE -ne 0) {
  throw "Piper verification failed ($LASTEXITCODE)."
}
& $whisperExecutable --help | Out-Null
if ($LASTEXITCODE -ne 0) {
  throw "Whisper.cpp verification failed ($LASTEXITCODE)."
}

$ollama = Get-Command ollama -ErrorAction SilentlyContinue
if (-not $ollama) {
  throw 'Ollama is required. Install it, then rerun setup.bat.'
}
$installedModels = (& $ollama.Source list 2>&1 | Out-String)
if ($LASTEXITCODE -ne 0) {
  throw 'Ollama is installed but its local service is unavailable. Start Ollama and rerun setup.bat.'
}
foreach ($modelName in @((Get-Setting 'OLLAMA_CHAT_MODEL'), (Get-Setting 'OLLAMA_EMBED_MODEL'))) {
  if ($installedModels -notmatch [regex]::Escape($modelName)) {
    & $ollama.Source pull $modelName
    if ($LASTEXITCODE -ne 0) {
      throw "Could not download Ollama model $modelName."
    }
  } else {
    Write-Host "Ollama model already installed: $modelName"
  }
}

Write-Host 'Whisper.cpp, Piper, OCR data, and configured Ollama models are ready.'
