# Starts the platform with live MT5 data. First run installs what it needs.
# Open MetaTrader 5 and log in before running this.
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
function Check($step) { if ($LASTEXITCODE -ne 0) { throw "$step failed. See the message above." } }

if (-not (Test-Path ".venv")) { python -m venv .venv; Check "Creating the Python environment" }
.\.venv\Scripts\python.exe -m pip install -q -r backend\requirements.txt; Check "Installing Python packages"
if (-not (Test-Path "frontend\node_modules")) { Push-Location frontend; npm.cmd install; Check "Installing frontend packages"; Pop-Location }

$env:MARKET_DATA_PROVIDER = "mt5-live"
Start-Process powershell -ArgumentList "-NoExit", "-Command", ".\.venv\Scripts\python.exe -m uvicorn backend.app.main:app --port 8000"
Start-Process powershell -ArgumentList "-NoExit", "-Command", "npm.cmd run dev" -WorkingDirectory "$PSScriptRoot\frontend"
Start-Sleep -Seconds 6
Start-Process "http://localhost:5173/confluence"
