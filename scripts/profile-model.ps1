param(
  [string]$Model = "qwen3:4b",
  [int]$Runs = 3
)

$ollamaUrl = "http://127.0.0.1:11434/api/chat"
$prompt = @"
Topic: React component state
Question: When should state be lifted to a common parent?
Candidate answer: When two or more sibling components need the same changing value, store it in their nearest common parent and pass it through props. Keep unrelated state local.
Reference: State updates schedule renders. Shared state belongs in the nearest common ancestor of its consumers.
Do not repeat the asked question: When should state be lifted to a common parent?
"@
$schema = @{
  type = "object"
  properties = @{
    score = @{ type = "number"; minimum = 0; maximum = 10 }
    good = @{ type = "array"; items = @{ type = "string" } }
    missing = @{ type = "array"; items = @{ type = "string" } }
    better_answer = @{ type = "string" }
    next_question = @{ type = "string" }
    covered_topics = @{ type = "array"; items = @{ type = "string" } }
    coverage_complete = @{ type = "boolean" }
  }
  required = @("score", "good", "missing", "better_answer", "next_question", "covered_topics", "coverage_complete")
  additionalProperties = $false
}
$results = @()

for ($run = 1; $run -le $Runs; $run++) {
  $body = @{
    model = $Model
    stream = $false
    think = $false
    format = $schema
    options = @{ temperature = 0; num_ctx = 4096; num_predict = 256 }
    messages = @(
      @{ role = "system"; content = "Evaluate the candidate's actual response fairly. Return non-empty specific feedback, an improved answer, and exactly one distinct next question as JSON matching the supplied schema. A score of zero is only for an irrelevant answer and has no good items. Scores below seven include a concrete gap." },
      @{ role = "user"; content = $prompt }
    )
  } | ConvertTo-Json -Depth 5

  $started = Get-Date
  try {
    $response = Invoke-RestMethod -Uri $ollamaUrl -Method Post -ContentType "application/json" -Body $body -TimeoutSec 180
    $elapsed = ((Get-Date) - $started).TotalSeconds
    $results += [PSCustomObject]@{
      Run = $run
      Seconds = [math]::Round($elapsed, 2)
      Score = ($response.message.content | ConvertFrom-Json).score
      ResponseTokens = $response.eval_count
      Answer = $response.message.content
    }
  } catch {
    $elapsed = ((Get-Date) - $started).TotalSeconds
    $results += [PSCustomObject]@{
      Run = $run
      Seconds = [math]::Round($elapsed, 2)
      Score = "FAILED"
      Error = $_.Exception.Message
    }
  }
}

$results | Format-Table -AutoSize
if ($results.Count) {
  $average = ($results | Measure-Object -Property Seconds -Average).Average
  Write-Output ("Model={0}; Runs={1}; AverageSeconds={2:N2}" -f $Model, $Runs, $average)
}
