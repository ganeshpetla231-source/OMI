$ErrorActionPreference = 'Continue'
$reportPath = Join-Path $PSScriptRoot 'offline-report.txt'
$results = New-Object System.Collections.Generic.List[string]
$failures = 0

function Add-Check([string]$Name, [bool]$Passed, [string]$Detail) {
  $status = if ($Passed) { 'PASS' } else { 'FAIL' }
  if (-not $Passed) { $script:failures += 1 }
  $script:results.Add(('{0} | {1} | {2}' -f $status, $Name, $Detail))
  Write-Host ('{0} {1}: {2}' -f $status, $Name, $Detail)
}

function Get-LocalJson([string]$Url, [int]$TimeoutSeconds = 10) {
  return Invoke-RestMethod -UseBasicParsing -Uri $Url -TimeoutSec $TimeoutSeconds
}

Write-Host 'Checking independent external HTTPS endpoints (the expected result is unreachable)...'
$reachableEndpoints = New-Object System.Collections.Generic.List[string]
$internetEndpoints = @('https://example.com/', 'https://github.com/', 'https://www.microsoft.com/')
foreach ($endpoint in $internetEndpoints) {
  try {
    $probe = Invoke-WebRequest -UseBasicParsing -Method Head -Uri $endpoint -TimeoutSec 5
    $reachableEndpoints.Add("$endpoint returned HTTP $($probe.StatusCode)")
  } catch {
    $response = $_.Exception.Response
    if ($response) {
      $reachableEndpoints.Add("$endpoint returned HTTP $([int]$response.StatusCode)")
    }
  }
}
$internetAvailable = $reachableEndpoints.Count -gt 0
$internetDetail = if ($internetAvailable) {
  "External HTTPS reachable: $($reachableEndpoints -join '; ')"
} else {
  "All $($internetEndpoints.Count) external HTTPS probes could not connect."
}
Add-Check 'Internet disconnected' (-not $internetAvailable) $internetDetail

$ollama = $null
try {
  $ollama = Get-LocalJson 'http://127.0.0.1:11434/api/tags'
  $modelNames = @($ollama.models | ForEach-Object { $_.name })
  $modelsReady = ($modelNames -contains 'qwen3:4b' -or $modelNames -contains 'qwen3:4b:latest') `
    -and ($modelNames -contains 'nomic-embed-text' -or $modelNames -contains 'nomic-embed-text:latest')
  Add-Check 'Local Ollama and models' $modelsReady ("qwen3:4b and nomic-embed-text present: $modelsReady")
} catch {
  Add-Check 'Local Ollama and models' $false $_.Exception.Message
}

$backend = $null
try {
  $backend = Get-LocalJson 'http://127.0.0.1:5000/api/health/database'
  $databaseReady = $backend.success -and $backend.data.database -eq 'connected'
  Add-Check 'Main API and cloud MongoDB' $databaseReady ("database=$($backend.data.database)")
} catch {
  Add-Check 'Main API and cloud MongoDB' $false $_.Exception.Message
}

try {
  $frontend = Get-LocalJson 'http://127.0.0.1:5173/api/health/database'
  $frontendReady = $frontend.success -and $frontend.data.database -eq 'connected'
  Add-Check 'Frontend API proxy' $frontendReady ("database=$($frontend.data.database)")
  $route = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:5173/interview/offline-coach' -TimeoutSec 10
  Add-Check 'Offline Coach route' ($route.StatusCode -eq 200) "HTTP $($route.StatusCode)"
} catch {
  Add-Check 'Frontend and Coach route' $false $_.Exception.Message
}

$coach = $null
try {
  $coach = Get-LocalJson 'http://127.0.0.1:4174/api/health'
  $coachReady = $coach.ollama -eq 'online' -and $coach.chatModel.available -and $coach.embeddingModel.available -and $coach.interviewer.available
  Add-Check 'Offline Coach API and models' $coachReady "ollama=$($coach.ollama); chat=$($coach.chatModel.available); embeddings=$($coach.embeddingModel.available); interviewer=$($coach.interviewer.available)"
  $speech = Get-LocalJson 'http://127.0.0.1:4174/api/speech/health'
  Add-Check 'Local Whisper and Piper assets' ($speech.transcription -and $speech.synthesis) "Whisper=$($speech.transcription); Piper=$($speech.synthesis)"
} catch {
  Add-Check 'Offline Coach and local speech' $false $_.Exception.Message
}

try {
  $embeddingBody = @{
    model = 'nomic-embed-text'
    input = @('offline verification')
  } | ConvertTo-Json -Depth 4
  $embedding = Invoke-RestMethod -UseBasicParsing -Uri 'http://127.0.0.1:11434/api/embed' `
    -Method Post -ContentType 'application/json' -Body $embeddingBody -TimeoutSec 60
  $embeddingReady = $embedding.embeddings.Count -gt 0 -and $embedding.embeddings[0].Count -gt 0
  Add-Check 'Local embedding inference' $embeddingReady "dimensions=$($embedding.embeddings[0].Count)"
} catch {
  Add-Check 'Local embedding inference' $false $_.Exception.Message
}

try {
  $chatBody = @{
    question = 'Reply with exactly the word READY.'
  } | ConvertTo-Json -Depth 3
  $chat = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:4174/api/ask' `
    -Method Post -ContentType 'application/json' -Body $chatBody -TimeoutSec 180
  $hasAnswer = $chat.StatusCode -eq 200 -and $chat.Content -match '(?m)^event: (token|notice)$'
  $hasError = $chat.Content -match '(?m)^event: error$'
  Add-Check 'Local AI answer stream' ($hasAnswer -and -not $hasError) "HTTP $($chat.StatusCode); streamed answer=$hasAnswer"
} catch {
  Add-Check 'Local AI answer stream' $false $_.Exception.Message
}

$header = @(
  'OMI offline verification report',
  ('Run time: {0}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss zzz')),
  ('Computer: {0}' -f $env:COMPUTERNAME),
  'A PASS for the internet row means the external HTTPS probe was unreachable.'
)
$summary = if ($failures -eq 0) { 'Overall: PASS' } else { "Overall: FAIL ($failures check(s) failed)" }
@($header + '' + $results.ToArray() + '' + $summary) | Set-Content -LiteralPath $reportPath -Encoding UTF8
Write-Host ("Report saved to {0}" -f $reportPath)
if ($failures -gt 0) { exit 1 }
exit 0
