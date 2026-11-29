param([string]$ApiPath = "C:\Users\npava\Downloads\issuetrack-api\issuetrack-api")
if (Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction SilentlyContinue) {
  throw "Port 3000 is already in use. Stop the running API first (Ctrl+C in its terminal)."
}

Set-Location $ApiPath
$env:AUTH_USERNAME = 'loadtest'
$env:AUTH_PASSWORD_HASH = (node -e "console.log(require('bcryptjs').hashSync('LoadTest2026', 10))")
$env:RATE_LIMIT_GENERAL_MAX = 1000000
$env:DB_PATH = "$env:TEMP\issuetrack-loadtest.json"
Remove-Item $env:DB_PATH -ErrorAction SilentlyContinue

Write-Host "Running branch: $(git branch --show-current) at commit $(git rev-parse --short HEAD)"
npm start