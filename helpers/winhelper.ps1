# ASCII Saver - Windows helper.
# Long-running: reads one command per line on stdin, answers with one JSON line on stdout.
#   "state <id>"  -> { id, type:'state', quns }   (SHQueryUserNotificationState: 2 busy/fullscreen,
#                                                  3 Direct3D fullscreen, 4 presentation mode)
#   "media <id>"  -> { id, type:'media', playing, kind, title, artist, album, key, art }
#   "unlayer <id> <hwnd>" -> { id, type:'unlayer', wasLayered, layered }  (clears WS_EX_LAYERED)
#                    art (base64 image) is only included when the track changes.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

function Out-Json($obj) {
    [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 4))
    [Console]::Out.Flush()
}

Add-Type -Namespace AsciiSaver -Name Native -MemberDefinition @'
[DllImport("shell32.dll")]
public static extern int SHQueryUserNotificationState(out int state);
'@

# ---- WinRT media (Global System Media Transport Controls) -------------------------
Add-Type -Namespace AsciiSaver -Name Win -MemberDefinition @'
[DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")]
public static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);
[DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")]
public static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int nIndex, IntPtr dwNewLong);
[DllImport("user32.dll")]
public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
'@

$mediaOk = $false
try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $script:asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
    function Await($op, [Type]$resultType) {
        $task = $script:asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
        if (-not $task.Wait(3000)) { throw 'WinRT call timed out' }
        $task.Result
    }
    $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]
    $null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType,Windows.Storage.Streams,ContentType=WindowsRuntime]
    $script:mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) `
                        ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
    $mediaOk = $true
} catch {
    $script:mediaError = "$_"
}

$script:lastKey = $null

function Get-Media($id) {
    if (-not $mediaOk) { return @{ id = $id; type = 'media'; playing = $false; error = $script:mediaError } }
    # Prefer a session that is actually playing; fall back to Windows' "current" one.
    $session = $null
    foreach ($s in $script:mgr.GetSessions()) {
        if ($s.GetPlaybackInfo().PlaybackStatus -eq [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionPlaybackStatus]::Playing) { $session = $s; break }
    }
    if (-not $session) { $session = $script:mgr.GetCurrentSession() }
    if (-not $session) { return @{ id = $id; type = 'media'; playing = $false } }

    $info = $session.GetPlaybackInfo()
    $playing = $info.PlaybackStatus -eq [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionPlaybackStatus]::Playing
    $kind = 'unknown'
    if ($null -ne $info.PlaybackType) { $kind = "$($info.PlaybackType)".ToLower() }   # music / video / image

    $props = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
    $key = "$($session.SourceAppUserModelId)|$($props.Title)|$($props.Artist)|$($props.AlbumTitle)"
    $art = $null
    if ($key -ne $script:lastKey -and $props.Title) {
        if ($props.Thumbnail) {
            try {
                $ras = Await ($props.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
                $stream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($ras)
                $ms = New-Object System.IO.MemoryStream
                $stream.CopyTo($ms)
                $art = [Convert]::ToBase64String($ms.ToArray())
                $stream.Dispose(); $ms.Dispose()
            } catch { $art = $null }
        }
        $script:lastKey = $key
    }
    return @{
        id = $id; type = 'media'; playing = $playing; kind = $kind; app = "$($session.SourceAppUserModelId)"
        title = "$($props.Title)"; artist = "$($props.Artist)"; album = "$($props.AlbumTitle)"
        key = $key; art = $art; hasNewArt = ($null -ne $art)
    }
}

Out-Json @{ type = 'ready'; media = $mediaOk }

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $parts = $line.Trim().Split(' ')
    $cmd = $parts[0]; $id = if ($parts.Count -gt 1) { [int]$parts[1] } else { 0 }
    try {
        switch ($cmd) {
            'state' {
                $st = 0
                $null = [AsciiSaver.Native]::SHQueryUserNotificationState([ref]$st)
                Out-Json @{ id = $id; type = 'state'; quns = $st }
            }
            'media' { Out-Json (Get-Media $id) }
            'resetart' { $script:lastKey = $null; Out-Json @{ id = $id; type = 'ok' } }
            'unlayer' {
                # "unlayer <id> <hwnd>": clear WS_EX_LAYERED (0x80000) from GWL_EXSTYLE (-20)
                $h = [IntPtr][Int64]$parts[2]
                $ex = [AsciiSaver.Win]::GetWindowLongPtr($h, -20).ToInt64()
                $had = ($ex -band 0x80000) -ne 0
                if ($had) {
                    $null = [AsciiSaver.Win]::SetWindowLongPtr($h, -20, [IntPtr]([Int64]($ex -band (-bnot [Int64]0x80000))))
                    # SWP_NOSIZE|SWP_NOMOVE|SWP_NOZORDER|SWP_NOACTIVATE|SWP_FRAMECHANGED
                    $null = [AsciiSaver.Win]::SetWindowPos($h, [IntPtr]::Zero, 0, 0, 0, 0, 0x37)
                }
                $after = [AsciiSaver.Win]::GetWindowLongPtr($h, -20).ToInt64()
                Out-Json @{ id = $id; type = 'unlayer'; wasLayered = $had; layered = (($after -band 0x80000) -ne 0) }
            }
            'quit' { exit 0 }
            default { Out-Json @{ id = $id; type = 'error'; message = "unknown command $cmd" } }
        }
    } catch {
        Out-Json @{ id = $id; type = 'error'; message = "$_" }
    }
}
