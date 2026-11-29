param(
  [string]$ApiPath = "C:\Users\npava\Downloads\issuetrack-api\issuetrack-api",
  [string]$K6Dir = "C:\Users\npava\Downloads\issuetrack-performance-tests",
  [string[]]$Branches = @("master", "perf/store-cache"),
  [int]$Rounds = 3,
  [string]$Target = "get",
  [int]$Seed = 2000,
  [string]$Limit = ""
)

if (Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue) {
  throw "Port 3000 is already in use. Stop the running API first (Ctrl+C in its terminal)."
}
Set-Location $ApiPath
if (git status --porcelain) { throw "API repo has uncommitted changes. Commit or stash them first." }
$startBranch = git branch --show-current

$env:AUTH_USERNAME = 'loadtest'
$env:AUTH_PASSWORD_HASH = (node -e "console.log(require('bcryptjs').hashSync('LoadTest2026', 10))")
$env:RATE_LIMIT_GENERAL_MAX = 1000000
$env:DB_PATH = "$env:TEMP\issuetrack-compare.json"
$errLog = "$env:TEMP\issuetrack-api-err.log"
$outLog = "$env:TEMP\issuetrack-api-out.log"

$results = @()
try {
  foreach ($round in 1..$Rounds) {
    foreach ($branch in $Branches) {
      Set-Location $ApiPath
      git switch $branch --quiet
      $commit = git rev-parse --short HEAD
      Remove-Item $env:DB_PATH -ErrorAction SilentlyContinue

      $server = Start-Process node -ArgumentList "src/server.js" -WorkingDirectory $ApiPath `
        -PassThru -WindowStyle Hidden -RedirectStandardError $errLog -RedirectStandardOutput $outLog
      try {
        $up = $false
        foreach ($t in 1..30) {
          Start-Sleep -Milliseconds 500
          try { Invoke-RestMethod http://localhost:3000/health | Out-Null; $up = $true; break } catch {}
        }
        if (-not $up) { throw "API did not start on $branch. See $errLog" }

        Set-Location $K6Dir
        $k6args = @("run", "--quiet", "-e", "API_USER=loadtest", "-e", "API_PASS=LoadTest2026",
                    "-e", "TARGET=$Target", "-e", "SEED_COUNT=$Seed")
        if ($Limit) { $k6args += @("-e", "LIST_LIMIT=$Limit") }
        $k6args += "k6\endpoint.js"
        $out = & k6 @k6args 2>&1 | Out-String

        $iters = $null
        if ($out -match 'iterations\.+:\s+(\d+)') { $iters = [int]$Matches[1] }
        $failed = '?'
        if ($out -match 'checks_failed\.+:\s+([\d.]+)%') { $failed = $Matches[1] }
        $rps = $null
        if ($iters) { $rps = [math]::Round($iters / 30) }

        $results += [pscustomobject]@{ Round = $round; Branch = $branch; Commit = $commit; ReqPerSec = $rps; ChecksFailedPct = $failed }
        "Round $round  $branch ($commit): $rps req/s"
      }
      finally {
        Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 1
      }
    }
  }
}
finally {
  Set-Location $ApiPath
  git switch $startBranch --quiet
  Set-Location $K6Dir
}

$results | Format-Table -AutoSize
$results | Group-Object Branch | ForEach-Object {
  $sorted = @($_.Group.ReqPerSec | Sort-Object)
  "{0}: median {1} req/s (runs: {2})" -f $_.Name, $sorted[[int][math]::Floor(($sorted.Count - 1) / 2)], ($sorted -join ", ")
}