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
  $defaults = @{
    'PIPER_TELUGU_VOICE_URL' = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/te/te_IN/venkatesh/medium/te_IN-venkatesh-medium.onnx?download=true'
    'PIPER_TELUGU_VOICE_SHA256' = 'dfaa5b7833cd48d946f3fe18c9c934aaa4e8590aac6922fddf34783a694c3c87'
    'PIPER_TELUGU_VOICE_CONFIG_URL' = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/te/te_IN/venkatesh/medium/te_IN-venkatesh-medium.onnx.json?download=true'
    'PIPER_TELUGU_VOICE_MODEL' = 'runtime/voices/te_IN-venkatesh-medium.onnx'
    'PIPER_TELUGU_VOICE_CONFIG' = 'runtime/voices/te_IN-venkatesh-medium.onnx.json'
    'PIPER_HINDI_VOICE_URL' = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/hi/hi_IN/rohan/medium/hi_IN-rohan-medium.onnx?download=true'
    'PIPER_HINDI_VOICE_SHA256' = 'e82106e40596a508ee0fabea75cdcd0386cb2a7df87a26e81aef9b08d79eb592'
    'PIPER_HINDI_VOICE_CONFIG_URL' = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/hi/hi_IN/rohan/medium/hi_IN-rohan-medium.onnx.json?download=true'
    'PIPER_HINDI_VOICE_MODEL' = 'runtime/voices/hi_IN-rohan-medium.onnx'
    'PIPER_HINDI_VOICE_CONFIG' = 'runtime/voices/hi_IN-rohan-medium.onnx.json'
  }
  if ((-not $settings.ContainsKey($Name) -or [string]::IsNullOrWhiteSpace($settings[$Name])) -and $defaults.ContainsKey($Name)) {
    return $defaults[$Name]
  }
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
    Write-Warning "Existing file failed size/hash verification; replacing it: $Destination"
    Remove-Item -LiteralPath $Destination -Force
  }

  $downloadPath = "$Destination.download"
  for ($attempt = 1; $attempt -le 2; $attempt++) {
    if (Test-Path -LiteralPath $downloadPath) {
      Remove-Item -LiteralPath $downloadPath -Force
    }

    Write-Host "Downloading $Url (attempt $attempt of 2)"
    & curl.exe --fail --location --retry 3 --output $downloadPath $Url
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $downloadPath)) {
      if (Test-Path -LiteralPath $downloadPath) {
        Remove-Item -LiteralPath $downloadPath -Force
      }
      if ($attempt -eq 2) {
        throw "Download failed after 2 attempts ($LASTEXITCODE): $Url"
      }
      Write-Warning 'Download failed; retrying once.'
      continue
    }

    $downloaded = Get-Item -LiteralPath $downloadPath
    $downloadedHash = (Get-FileHash -LiteralPath $downloadPath -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($downloaded.Length -eq $ExpectedLength -and $downloadedHash -eq $ExpectedSha256.ToLowerInvariant()) {
      Move-Item -LiteralPath $downloadPath -Destination $Destination -Force
      Write-Host "Verified download: $Destination ($($downloaded.Length) bytes)"
      return
    }

    Remove-Item -LiteralPath $downloadPath -Force
    if ($attempt -eq 2) {
      throw "Downloaded file failed size/hash verification after 2 attempts: $Destination"
    }
    Write-Warning "Downloaded file failed size/hash verification; retrying once: $Destination"
  }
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
  63221984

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

foreach ($voice in @(
  @{
    Language = 'Telugu'
    ModelLength = 63516050
    UrlSetting = 'PIPER_TELUGU_VOICE_URL'
    HashSetting = 'PIPER_TELUGU_VOICE_SHA256'
    ModelSetting = 'PIPER_TELUGU_VOICE_MODEL'
    ConfigUrlSetting = 'PIPER_TELUGU_VOICE_CONFIG_URL'
    ConfigSetting = 'PIPER_TELUGU_VOICE_CONFIG'
  },
  @{
    Language = 'Hindi'
    ModelLength = 63221984
    UrlSetting = 'PIPER_HINDI_VOICE_URL'
    HashSetting = 'PIPER_HINDI_VOICE_SHA256'
    ModelSetting = 'PIPER_HINDI_VOICE_MODEL'
    ConfigUrlSetting = 'PIPER_HINDI_VOICE_CONFIG_URL'
    ConfigSetting = 'PIPER_HINDI_VOICE_CONFIG'
  }
)) {
  $voiceModel = Join-Path $projectRoot (Get-Setting $voice.ModelSetting)
  Download-VerifiedFile (Get-Setting $voice.UrlSetting) $voiceModel (Get-Setting $voice.HashSetting) $voice.ModelLength
  $voiceConfig = Join-Path $projectRoot (Get-Setting $voice.ConfigSetting)
  if (-not (Test-Path -LiteralPath $voiceConfig)) {
    & curl.exe --fail --location --retry 3 --output $voiceConfig (Get-Setting $voice.ConfigUrlSetting)
    if ($LASTEXITCODE -ne 0) {
      throw "$($voice.Language) Piper voice config download failed ($LASTEXITCODE)."
    }
    if ((Get-Item -LiteralPath $voiceConfig).Length -lt 1000) {
      throw "Downloaded $($voice.Language) Piper voice config is unexpectedly small."
    }
  }
  & node -e "JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'))" $voiceConfig
  if ($LASTEXITCODE -ne 0) {
    throw "$($voice.Language) Piper voice config is not valid JSON."
  }
}

$fontDir = Join-Path $projectRoot '..\Frontend\public\assets\fonts'
New-Item -ItemType Directory -Force -Path $fontDir | Out-Null
foreach ($fontFile in @('NotoSansTelugu.ttf', 'NotoSansDevanagari.ttf', 'OFL-NotoSansTelugu.txt', 'OFL-NotoSansDevanagari.txt')) {
  $fontPath = Join-Path $fontDir $fontFile
  if (-not (Test-Path -LiteralPath $fontPath)) {
    throw "Bundled Indic font or license is missing: $fontPath"
  }
}
$standaloneFontDir = Join-Path $projectRoot 'client\public\assets\fonts'
New-Item -ItemType Directory -Force -Path $standaloneFontDir | Out-Null
Copy-Item -Path (Join-Path $fontDir '*') -Destination $standaloneFontDir -Force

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

Write-Host 'Whisper.cpp, English/Telugu/Hindi Piper voices, Indic fonts, OCR data, and configured Ollama models are ready.'
