# ASCII Saver - Windows helper.
# Long-running: reads one command per line on stdin, answers with one JSON line on stdout.
#   "state <id>"  -> { id, type:'state', quns, fullscreen: [{ process, class, title }] }   (SHQueryUserNotificationState: 2 busy/fullscreen,
#                                                  3 Direct3D fullscreen, 4 presentation mode)
#   "media <id>"  -> { id, type:'media', playing, kind, title, artist, album, key, art }
#   "unlayer <id> <hwnd>" -> { id, type:'unlayer', wasLayered, layered }  (clears WS_EX_LAYERED)
#   "layer <id> <hwnd>"   -> { id, type:'layer', wasLayered }  (sets it again, opaque, before a fade-out)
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
[DllImport("user32.dll")]
public static extern bool SetLayeredWindowAttributes(IntPtr hWnd, uint crKey, byte bAlpha, uint dwFlags);
'@

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

namespace AsciiSaver {
  /* Finds windows that exactly cover a monitor with no title bar (fullscreen video,
   * browser fullscreen, borderless games). Skips the desktop/taskbar, cloaked windows,
   * click-through or tool overlays, and normal maximized windows (they have a caption). */
  public static class FsScan {
    delegate bool EnumProc(IntPtr h, IntPtr l);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr h, int i);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);

    [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }

    static readonly string[] ShellClasses = { "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "Windows.UI.Core.CoreWindow" };

    /* one line per fullscreen window: "pid<TAB>class<TAB>title"; skips the given process ids */
    public static string[] Find(uint[] skipPids) {
      var found = new List<string>();
      var skip = new HashSet<uint>(skipPids ?? new uint[0]);
      EnumWindows((h, l) => {
        try {
          if (!IsWindowVisible(h) || IsIconic(h)) return true;
          int cloaked;
          if (DwmGetWindowAttribute(h, 14 /* DWMWA_CLOAKED */, out cloaked, 4) == 0 && cloaked != 0) return true;
          long style = GetWindowLongPtr(h, -16).ToInt64(), ex = GetWindowLongPtr(h, -20).ToInt64();
          if ((style & 0x00C00000L) == 0x00C00000L) return true;          // has a title bar (normal / maximized window)
          if ((ex & 0x00000080L) != 0 || (ex & 0x00000020L) != 0 || (ex & 0x08000000L) != 0) return true;   // tool / click-through / no-activate overlays
          var cls = new StringBuilder(256); GetClassName(h, cls, 256);
          if (Array.IndexOf(ShellClasses, cls.ToString()) >= 0) return true;
          uint pid; GetWindowThreadProcessId(h, out pid);
          if (skip.Contains(pid)) return true;
          RECT r; if (!GetWindowRect(h, out r)) return true;
          var mi = new MONITORINFO(); mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
          if (!GetMonitorInfo(MonitorFromWindow(h, 2 /* nearest */), ref mi)) return true;
          RECT m = mi.rcMonitor;
          if (r.L <= m.L && r.T <= m.T && r.R >= m.R && r.B >= m.B) {
            var title = new StringBuilder(256); GetWindowText(h, title, 256);
            found.Add(pid + "\t" + cls + "\t" + title);
          }
        } catch { }
        return true;
      }, IntPtr.Zero);
      return found.ToArray();
    }
  }
}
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
                # Windows' own flag misses browser fullscreen (and only looks at the main monitor),
                # so also look for any window covering a whole monitor without a title bar
                $skip = @([uint32]$PID)
                if ($env:ASCII_SAVER_PID) { $skip += [uint32]$env:ASCII_SAVER_PID }
                $fs = @()
                try {
                    foreach ($line in [AsciiSaver.FsScan]::Find([uint32[]]$skip)) {
                        $p = $line.Split("`t")
                        $name = ''
                        try { $name = (Get-Process -Id ([int]$p[0]) -ErrorAction Stop).ProcessName } catch {}
                        $fs += @{ process = $name; class = $p[1]; title = $p[2] }
                    }
                } catch {}
                Out-Json @{ id = $id; type = 'state'; quns = $st; fullscreen = @($fs) }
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
            'layer' {
                # "layer <id> <hwnd>": give WS_EX_LAYERED back, fully opaque, so the window can fade out
                $h = [IntPtr][Int64]$parts[2]
                $ex = [AsciiSaver.Win]::GetWindowLongPtr($h, -20).ToInt64()
                $had = ($ex -band 0x80000) -ne 0
                if (-not $had) {
                    $null = [AsciiSaver.Win]::SetWindowLongPtr($h, -20, [IntPtr]([Int64]($ex -bor 0x80000)))
                }
                $null = [AsciiSaver.Win]::SetLayeredWindowAttributes($h, 0, 255, 0x2)   # LWA_ALPHA
                Out-Json @{ id = $id; type = 'layer'; wasLayered = $had }
            }
            'quit' { exit 0 }
            default { Out-Json @{ id = $id; type = 'error'; message = "unknown command $cmd" } }
        }
    } catch {
        Out-Json @{ id = $id; type = 'error'; message = "$_" }
    }
}
