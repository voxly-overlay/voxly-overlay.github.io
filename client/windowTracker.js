'use strict';

const { spawn } = require('child_process');
const winRules = require('./winRules');

/**
 * Lightweight Windows window tracker.
 *
 * A single long-lived PowerShell process polls RobloxPlayerBeta.exe through
 * WinAPI (GetClientRect + ClientToScreen / GetForegroundWindow / IsIconic)
 * every 25 ms and writes one compact JSON line per tick to stdout.
 * Coordinates describe the inner game client area, not the outer window frame.
 * No native npm modules.
 */

const MIN_GAME_WIDTH = 400;
const MIN_GAME_HEIGHT = 300;

const TRACKER_SCRIPT = `
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Text;
using System.Runtime.InteropServices;
public static class Win32 {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);

  // WS_EX_TOOLWINDOW (0x80) marks tooltips, palettes and other helpers that
  // never appear in the taskbar. The Roblox game window does not use it.
  public static List<IntPtr> ByProcess(uint pid, bool skipToolWindows) {
    List<IntPtr> handles = new List<IntPtr>();
    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      uint windowPid;
      GetWindowThreadProcessId(hWnd, out windowPid);
      if (windowPid != pid) return true;
      if (skipToolWindows) {
        int ex = GetWindowLong(hWnd, -20); // GWL_EXSTYLE
        if ((ex & 0x80) != 0) return true;
      }
      handles.Add(hWnd);
      return true;
    }, IntPtr.Zero);
    return handles;
  }
}
"@
$minW = ${MIN_GAME_WIDTH}
$minH = ${MIN_GAME_HEIGHT}
$lastSignature = ''
$lastHwnd = [int64]0
function Get-GameWindow($p) {
  $minTool = [Win32]::ByProcess([uint32]$p.Id, $true)
  $all = [Win32]::ByProcess([uint32]$p.Id, $false)
  $best = $null
  $bestScore = -1
  foreach ($candidate in $all) {
    $h = [IntPtr]$candidate
    $cls = New-Object System.Text.StringBuilder 256
    [Win32]::GetClassName($h, $cls, 256) | Out-Null
    $className = $cls.ToString()
    if ($className -ieq 'tooltips_class32') { continue }
    if ($minTool -notcontains $candidate -and (($className -ieq 'tooltips_class32') -or ($className -imatch 'tooltip'))) { continue }
    $r = New-Object Win32+RECT
    [Win32]::GetClientRect($h, [ref]$r) | Out-Null
    $w = $r.Right - $r.Left
    $ht = $r.Bottom - $r.Top
    # 0.9.33: свёрнутое окно (IsIconic) отдаёт ClientRect 0x0, но это тот же
    # игровой hwnd — иначе авто-сворачивание в трей никогда не срабатывает.
    $iconic = [Win32]::IsIconic($h)
    if (-not $iconic -and ($w -lt $minW -or $ht -lt $minH)) { continue }
    $score = 0
    if ([Win32]::IsWindowVisible($h)) { $score += 100000000 }
    if ($minTool -contains $candidate) { $score += 1000000 }
    if ($candidate -eq $lastHwnd) { $score += 100000 }
    $score += $w * $ht
    if ($score -gt $bestScore) {
      $bestScore = $score
      $best = @{ hwnd = $h; w = $w; h = $ht; cls = $className }
    }
  }
  return $best
}
while ($true) {
  $p = Get-Process -Name RobloxPlayerBeta -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $p) {
    if ($lastSignature -ne 'notfound') {
      [Console]::Out.WriteLine('{"found":false}')
      [Console]::Out.Flush()
      $lastSignature = 'notfound'
      $lastHwnd = [int64]0
    }
    Start-Sleep -Milliseconds 25
    continue
  }

  $game = Get-GameWindow $p
  if (-not $game) {
    # Process is alive but only tooltip/splash helpers exist right now (a
    # tooltip hovered over — □ ×, or the loading screen): keep the previous
    # state instead of hiding or repositioning the overlay.
    Start-Sleep -Milliseconds 25
    continue
  }

  $h = [IntPtr]$game.hwnd
  $lastHwnd = [int64]$h
  $origin = New-Object Win32+POINT
  [Win32]::ClientToScreen($h, [ref]$origin) | Out-Null

  $fg = [Win32]::GetForegroundWindow()
  $fgPid = [uint32]0
  [Win32]::GetWindowThreadProcessId($fg, [ref]$fgPid) | Out-Null
  $fgClass = New-Object System.Text.StringBuilder 256
  [Win32]::GetClassName($fg, $fgClass, 256) | Out-Null

  $minimized = [Win32]::IsIconic($h)
  $visible = [Win32]::IsWindowVisible($h)
  $focused = ($fgPid -eq [uint32]$p.Id)

  $signature = "$($p.Id)|$($h)|$($origin.X)|$($origin.Y)|$($game.w)|$($game.h)|$focused|$minimized|$visible"
  if ($signature -ne $lastSignature) {
    $sb = New-Object System.Text.StringBuilder 512
    [Win32]::GetWindowText($h, $sb, 512) | Out-Null

    $obj = [ordered]@{
      found = $true
      pid = $p.Id
      hwnd = [int64]$h
      left = $origin.X
      top = $origin.Y
      width = $game.w
      height = $game.h
      minimized = $minimized
      visible = $visible
      foregroundPid = $fgPid
      focused = $focused
      title = $sb.ToString()
      className = $game.cls
      foregroundClass = $fgClass.ToString()
    }

    [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress))
    [Console]::Out.Flush()
    $lastSignature = $signature
  }

  Start-Sleep -Milliseconds 25
}
`;

const FOCUS_SCRIPT = `
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class Win32Focus {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);

  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

  public static List<IntPtr> ByProcess(uint pid) {
    List<IntPtr> handles = new List<IntPtr>();
    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      uint windowPid;
      GetWindowThreadProcessId(hWnd, out windowPid);
      if (windowPid == pid) handles.Add(hWnd);
      return true;
    }, IntPtr.Zero);
    return handles;
  }

  public static bool Focus(IntPtr hWnd) {
    IntPtr foreground = GetForegroundWindow();
    if (foreground == hWnd) return true;

    // Restore only a genuinely minimized window. Calling ShowWindow on a
    // maximized/windowed Roblox resets its size after Enter-to-send.
    if (IsIconic(hWnd)) {
      ShowWindow(hWnd, 9); // SW_RESTORE
    }

    uint foregroundPid;
    uint foregroundThread = GetWindowThreadProcessId(foreground, out foregroundPid);
    uint currentThread = GetCurrentThreadId();
    bool attached = AttachThreadInput(currentThread, foregroundThread, true);
    bool result = SetForegroundWindow(hWnd);
    if (attached) AttachThreadInput(currentThread, foregroundThread, false);
    return result;
  }
}
"@
# Focus the real game client, never a tooltip or a splash helper: same rule as
# the tracker (>= 400x300, no WS_EX_TOOLWINDOW, not tooltips_class32).
$p = Get-Process -Name RobloxPlayerBeta -ErrorAction SilentlyContinue | Select-Object -First 1
if ($p) {
  $best = [intptr]::Zero
  $bestScore = -1
  foreach ($candidate in [Win32Focus]::ByProcess([uint32]$p.Id)) {
    $ex = [Win32Focus]::GetWindowLong($candidate, -20)
    if (($ex -band 0x80) -ne 0) { continue }
    $r = New-Object Win32Focus+RECT
    [Win32Focus]::GetClientRect($candidate, [ref]$r) | Out-Null
    $w = $r.Right - $r.Left
    $ht = $r.Bottom - $r.Top
    if ($w -lt 400 -or $ht -lt 300) { continue }
    $score = 0
    if ([Win32Focus]::IsWindowVisible($candidate)) { $score += 100000000 }
    $score += $w * $ht
    if ($score -gt $bestScore) {
      $bestScore = $score
      $best = $candidate
    }
  }
  if ($best -ne [intptr]::Zero) {
    [Win32Focus]::Focus($best) | Out-Null
  }
}
`;

/**
 * The renderer already skips tooltips; the tracker must never hand it one.
 * A miniature window (command-button tooltip, splash) is not the game client.
 */
function isTooltipState(state) {
  return winRules.isTooltipClass(state.className);
}

/**
 * True when the foreground window is the small helper window of the same
 * Roblox process — a tooltip over — □ × or up to two nested owners. The overlay
 * must keep its coverage and coordinates in that case instead of fading out.
 * Attention: Electron reports Win32 class names from BrowserWindow
 * ("Chrome_WidgetWin_1"), so only an explicit "tooltip" class is trusted here;
 * otherwise every Roblox player would turn focused=false.
 */
function isTooltipForeground(state) {
  return winRules.isElectronTooltip(state.foregroundClass);
}

function startWindowTracker({ onUpdate, onLog } = {}) {
  let stopped = false;
  let child = null;
  let buffer = '';
  let lastState = { found: false, updatedAt: 0 };
  let lastSignature = '';
  let restartTimer = null;

  const emit = (state) => {
    lastState = state;
    if (typeof onUpdate === 'function') {
      try {
        onUpdate(state);
      } catch (err) {
        console.error('[windowTracker:update]', err);
      }
    }
  };

  const spawnTracker = () => {
    if (stopped) return;

    try {
      child = spawn(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', TRACKER_SCRIPT],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
      );
    } catch (err) {
      console.error('[windowTracker:spawn]', err.message);
      scheduleRestart();
      return;
    }

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) {
          try {
            const parsed = JSON.parse(line);
            if (parsed.found && isTooltipState(parsed)) {
              // Tooltip/splash window: keep the last real game state untouched.
              if (typeof onLog === 'function') {
                onLog(`ignored helper window: ${parsed.className || 'unknown'}`);
              }
              continue;
            }
            const signature = [
              parsed.found,
              parsed.pid,
              parsed.hwnd,
              parsed.left,
              parsed.top,
              parsed.width,
              parsed.height,
              parsed.focused,
              parsed.minimized,
              parsed.visible,
              parsed.foregroundClass
            ].join('|');
            if (signature !== lastSignature) {
              lastSignature = signature;
              parsed.updatedAt = Date.now();
              parsed.helperForeground = parsed.found ? isTooltipForeground(parsed) : false;
              emit(parsed);
            }
          } catch (err) {
            if (typeof onLog === 'function') onLog(`bad json: ${line.slice(0, 200)}`);
          }
        }
        newline = buffer.indexOf('\n');
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      const text = String(chunk).trim();
      if (text && typeof onLog === 'function') onLog(text);
    });

    child.on('error', (err) => {
      console.error('[windowTracker:error]', err.message);
    });

    child.on('exit', (code) => {
      if (stopped) return;
      if (typeof onLog === 'function') onLog(`tracker exited (${code}); restarting`);
      scheduleRestart();
    });
  };

  const scheduleRestart = () => {
    if (stopped || restartTimer) return;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      spawnTracker();
    }, 1500);
    if (restartTimer.unref) restartTimer.unref();
  };

  spawnTracker();

  return {
    getState: () => ({ ...lastState }),
    focusRoblox: () => {
      try {
        const helper = spawn(
          'powershell.exe',
          ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', FOCUS_SCRIPT],
          { windowsHide: true, stdio: 'ignore' }
        );
        helper.on('error', (err) => console.error('[windowTracker:focus]', err.message));
        if (helper.unref) helper.unref();
      } catch (err) {
        console.error('[windowTracker:focus]', err.message);
      }
    },
    stop: () => {
      stopped = true;
      if (restartTimer) clearTimeout(restartTimer);
      if (child && !child.killed) {
        try {
          child.kill();
        } catch {
          // already gone
        }
      }
    }
  };
}

module.exports = {
  startWindowTracker,
  MIN_GAME_WIDTH,
  MIN_GAME_HEIGHT,
  TRACKER_SCRIPT,
  FOCUS_SCRIPT,
  isTooltipState,
  isTooltipForeground
};