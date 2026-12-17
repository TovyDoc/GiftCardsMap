# Harvest BUYME ALL from this PC and push the data to GitHub.
# BuyMe's Cloudflare blocks GitHub's servers, but not a home connection.
# Run by hand or daily from Windows Task Scheduler (see README).
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)
$git = "C:\Program Files\Git\cmd\git.exe"
$env:GIT_TERMINAL_PROMPT = "0"
$env:PYTHONIOENCODING = "utf-8"

& $git pull -q --rebase --autostash origin main
if ($LASTEXITCODE -ne 0) { throw "git pull failed" }

.\.venv\Scripts\python.exe -u -m harvester.run buyme *> data\buyme_run.log
$harvestCode = $LASTEXITCODE

& $git add data/buyme.json data/status.json data/places.json data/geocache.json
& $git diff --cached --quiet
if ($LASTEXITCODE -ne 0) {
    & $git commit -q -m "data: BuyMe from home $(Get-Date -Format yyyy-MM-dd)"
    & $git pull -q --rebase -X theirs origin main
    & $git push -q origin main
    if ($LASTEXITCODE -ne 0) { throw "git push failed" }
}
if ($harvestCode -ne 0) { throw "BuyMe harvest failed, see data\buyme_run.log" }
