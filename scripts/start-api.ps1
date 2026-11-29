param([string]$ApiPath = "C:\Users\npava\Downloads\issuetrack-api\issuetrack-api")

Set-Location $ApiPath
$env:AUTH_USERNAME = 'loadtest'
$env:AUTH_PASSWORD_HASH = (node -e "console.log(require('bcryptjs').hashSync('LoadTest2026', 10))")
$env:RATE_LIMIT_GENERAL_MAX = 1000000
$env:DB_PATH = "$env:TEMP\issuetrack-loadtest.json"
Remove-Item $env:DB_PATH -ErrorAction SilentlyContinue

Write-Host "Running branch: $(git branch --show-current)"
npm start