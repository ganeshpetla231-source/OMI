param(
  [string]$OutputDirectory = (Join-Path $PSScriptRoot "omi-diagnostics")
)

$ErrorActionPreference = "Continue"
$timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$outputFile = Join-Path $OutputDirectory "omi-status-$timestamp.txt"

function Write-Section([string]$title) {
  Write-Output "`n=== $title ==="
}

function Get-JsonHealth([string]$name, [string]$url) {
  try {
    $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 8
    [PSCustomObject]@{ name = $name; status = $response.StatusCode; url = $url; body = $response.Content }
  } catch {
    [PSCustomObject]@{ name = $name; status = "FAILED"; url = $url; body = $_.Exception.Message }
  }
}

$report = New-Object System.Collections.Generic.List[string]
$report.Add("OMI OFFLINE DIAGNOSTIC REPORT")
$report.Add("Captured: $(Get-Date -Format o)")
$report.Add("Computer: $env:COMPUTERNAME")
$report.Add("User: $env:USERNAME")

$os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
$cpu = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue
$memory = Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue
$drive = Get-PSDrive C -ErrorAction SilentlyContinue
$report.Add(("OS: {0} {1} {2}" -f $os.Caption, $os.Version, $os.OSArchitecture))
$report.Add(("CPU: {0}" -f $cpu.Name))
$report.Add(("RAM GB: {0}" -f [math]::Round($memory.TotalPhysicalMemory / 1GB, 1)))
$report.Add(("C free GB: {0}" -f [math]::Round($drive.Free / 1GB, 1)))

$services = @()
$services += Get-JsonHealth -name "MongoDB API" -url "http://127.0.0.1:5000/api/health/database"
$services += Get-JsonHealth -name "Offline Coach" -url "http://127.0.0.1:4174/api/health"
$services += Get-JsonHealth -name "OMI frontend proxy" -url "http://localhost:5173/api/health"
$services += Get-JsonHealth -name "Ollama" -url "http://127.0.0.1:11434/api/tags"

$report.Add("`n=== SERVICE STATUS ===")
foreach ($service in $services) {
  $report.Add(("{0}: {1}" -f $service.name, $service.status))
  $report.Add(("URL: {0}" -f $service.url))
  $report.Add(("BODY: {0}" -f $service.body))
}

$report.Add("`n=== LISTENING PORTS ===")
$ports = netstat -ano | Select-String ":5000|:5173|:4174|:11434"
foreach ($port in $ports) { $report.Add($port.ToString()) }

$report.Add("`n=== MONGODB SERVICE ===")
try {
  $mongo = Get-Service MongoDB -ErrorAction Stop
  $report.Add(("{0}: {1}, StartType={2}" -f $mongo.Name, $mongo.Status, $mongo.StartType))
} catch {
  $report.Add("MongoDB service: NOT FOUND")
}

$report.Add("`n=== OLLAMA MODELS ===")
try {
  foreach ($line in (ollama list 2>&1 | Out-String).Trim().Split("`r`n")) {
    $report.Add($line)
  }
  $report.Add("`n=== ACTIVE OLLAMA PROCESSES ===")
  foreach ($line in (ollama ps 2>&1 | Out-String).Trim().Split("`r`n")) {
    $report.Add($line)
  }
} catch {
  $report.Add("Ollama command: FAILED")
  $report.Add($_.Exception.Message)
}

$requiredAssets = @(
  "project\runtime\models\ggml-base.bin",
  "project\runtime\whisper\whisper-cli.exe",
  "project\runtime\voices\en_US-ljspeech-medium.onnx",
  "project\runtime\voices\en_US-ljspeech-medium.onnx.json",
  "project\runtime\piper-venv\Scripts\piper.exe",
  "project\client\public\assets\tessdata\eng.traineddata.gz",
  "project\client\public\assets\tessdata\tel.traineddata.gz"
)
$report.Add("`n=== REQUIRED LOCAL ASSETS ===")
foreach ($relativePath in $requiredAssets) {
  $path = Join-Path $PSScriptRoot $relativePath
  if (Test-Path $path) {
    $file = Get-Item $path
    $report.Add(("PASS: {0} | {1:N2} MB" -f $relativePath, ($file.Length / 1MB)))
  } else {
    $report.Add(("FAIL: {0} | MISSING" -f $relativePath))
  }
}

$report.Add("`n=== RECENT NODE PROCESSES ===")
foreach ($nodeProcess in (Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
  Select-Object ProcessId,Name,ExecutablePath)) {
  $report.Add(("{0} | {1} | {2}" -f $nodeProcess.ProcessId, $nodeProcess.Name, $nodeProcess.ExecutablePath))
}

$report.Add("`n=== RECENT SERVICE LOGS ===")
$logFiles = Get-ChildItem -Path $OutputDirectory -Filter "*.log" -File -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 8
if (-not $logFiles) {
  $report.Add("No launcher-captured logs yet. Start OMI with start.bat to capture service output.")
} else {
  foreach ($logFile in $logFiles) {
    $report.Add(("`n--- {0} ({1}) ---" -f $logFile.Name, $logFile.LastWriteTime.ToString("o")))
    foreach ($line in (Get-Content -Path $logFile.FullName -Tail 200 -ErrorAction SilentlyContinue)) {
      $report.Add($line)
    }
  }
}

$report | Set-Content -Encoding UTF8 $outputFile
Write-Output "Diagnostic report saved to: $outputFile"

