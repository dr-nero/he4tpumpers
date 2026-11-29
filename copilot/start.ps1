# Start the Site Visit Copilot on Windows (PowerShell), with the offline model if it is there.
#   cd copilot
#   .\start.ps1                                  # app on http://127.0.0.1:8000
#   .\start.ps1 -Phone                           # also reachable from your phone on the same Wi-Fi/hotspot
param(
  [string]$Model = "models\reonic-facts-1.7b.gguf",
  [string]$Llama = "llama\llama-server.exe",
  [switch]$Phone
)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if ((Test-Path $Llama) -and (Test-Path $Model)) {
  Write-Host "Starting the local model ($Model) on port 8080..."
  Start-Process -FilePath $Llama -ArgumentList @("-m", $Model, "--jinja", "--port", "8080", "-c", "4096") -WindowStyle Minimized
} else {
  Write-Host "Local model not found ($Llama / $Model). Offline mode will not work until you start llama-server."
}

if (-not (Test-Path ".env")) { Copy-Item ".env.example" ".env"; Write-Host "Created .env from .env.example - add your keys." }

$hostIp = if ($Phone) { "0.0.0.0" } else { "127.0.0.1" }
Write-Host "Open http://127.0.0.1:8000"
python -m uvicorn app.main:app --host $hostIp --port 8000
