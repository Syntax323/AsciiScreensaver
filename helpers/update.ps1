# ASCII Saver updater. Started by the app (from a copy in the temp folder, through Windows' WMI so
# it outlives the app) right before it quits:
# waits for the app to close, unpacks the downloaded release zip, copies it over the install
# folder and starts the app again. Everything it does goes into the log.
param(
  [Parameter(Mandatory = $true)][string]$Zip,
  [Parameter(Mandatory = $true)][string]$Dest,
  [Parameter(Mandatory = $true)][int]$WaitPid,
  [Parameter(Mandatory = $true)][string]$Exe,
  [Parameter(Mandatory = $true)][string]$Log,
  [string]$Version = '',
  [string]$Marker = ''
)
$ErrorActionPreference = 'Stop'
function Write-Log($m) { try { Add-Content -LiteralPath $Log -Value ("{0} update: {1}" -f (Get-Date -Format s), $m) } catch {} }

# first: tell the app this script is running, so it can close
if ($Marker) { try { Set-Content -LiteralPath $Marker -Value $PID } catch {} }
Write-Log "started (process $PID)"

$ok = $false
try {
  Write-Log "installing $Version into $Dest"
  try { Wait-Process -Id $WaitPid -Timeout 60 -ErrorAction SilentlyContinue } catch {}
  Start-Sleep -Milliseconds 800

  $work = Join-Path ([IO.Path]::GetDirectoryName($Zip)) 'extracted'
  if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::ExtractToDirectory($Zip, $work)

  # the zip holds one folder ("ASCII Saver-win32-x64") with the app in it
  $src = Get-ChildItem -LiteralPath $work -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'ASCII Saver.exe') } | Select-Object -First 1
  if (-not $src) {
    if (Test-Path -LiteralPath (Join-Path $work 'ASCII Saver.exe')) { $src = Get-Item -LiteralPath $work } else { throw 'the download has no ASCII Saver.exe in it' }
  }

  # copy over the install; files can stay locked for a moment after the app closes
  $code = 16
  for ($i = 0; $i -lt 10; $i++) {
    & robocopy $src.FullName $Dest /E /R:2 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    $code = $LASTEXITCODE
    if ($code -lt 8) { break }
    Start-Sleep -Seconds 2
  }
  if ($code -ge 8) { throw "copying the new files failed (robocopy code $code)" }
  $ok = $true
  Write-Log "installed $Version"
  # installed with the setup program: keep the version shown in Settings > Apps current
  $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\ASCII Saver'
  if ($Version -and (Test-Path $key)) { try { Set-ItemProperty -Path $key -Name DisplayVersion -Value ($Version.TrimStart('v')) } catch {} }
  try { Remove-Item -LiteralPath ([IO.Path]::GetDirectoryName($Zip)) -Recurse -Force } catch {}
} catch {
  Write-Log ("failed: " + $_.Exception.Message)
}

$args2 = @('--hidden')
if ($ok) { $args2 += '--updated' } else { $args2 += '--update-failed' }
Start-Process -FilePath $Exe -ArgumentList $args2
