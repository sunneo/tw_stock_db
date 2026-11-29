param([int]$ProcId, [string]$Out)
# 只截指定行程的主視窗範圍（不截整個螢幕，避免拍到使用者的其他視窗）。用法：powershell -File window_shot.ps1 -ProcId <pid> -Out <png>
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class WShot {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
'@
$h = (Get-Process -Id $ProcId).MainWindowHandle
$r = New-Object WShot+RECT
[WShot]::GetWindowRect($h, [ref]$r) | Out-Null
$w = $r.Right - $r.Left; $ht = $r.Bottom - $r.Top
$bm = New-Object System.Drawing.Bitmap $w, $ht
$g = [System.Drawing.Graphics]::FromImage($bm)
$g.CopyFromScreen($r.Left, $r.Top, 0, 0, $bm.Size)
$bm.Save($Out)
$g.Dispose(); $bm.Dispose()
