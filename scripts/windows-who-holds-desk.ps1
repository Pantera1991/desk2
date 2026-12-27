# Says why the installer cannot close a running Desk (W-23). It asks the Windows Restart Manager the same question as
# the installer of Tauri (CheckIfAppIsRunning), first about desk.exe and then about each process on its own.
# It closes nothing and changes nothing. Run it as the ordinary user, not as administrator:
#   powershell -ExecutionPolicy Bypass -File windows-who-holds-desk.ps1
param([string]$Exe = "$env:LOCALAPPDATA\Desk 2\desk.exe")

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class Rm {
  [StructLayout(LayoutKind.Sequential)] public struct Unique { public int Pid; public System.Runtime.InteropServices.ComTypes.FILETIME Start; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct Info {
    public Unique Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Name;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string Service;
    public int Type; public uint Status; public uint Session;
    [MarshalAs(UnmanagedType.Bool)] public bool Restartable;
  }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint h, int flags, System.Text.StringBuilder key);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint h);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint h, uint files, string[] names, uint apps, Unique[] procs, uint services, string[] serviceNames);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint h, out uint needed, ref uint count, [In, Out] Info[] list, out uint reasons);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

  public static uint Reasons; public static int Error;
  public static Info[] Ask(string file, Unique[] procs) {
    uint h; Reasons = 0;
    Error = RmStartSession(out h, 0, new System.Text.StringBuilder(64));
    if (Error != 0) return new Info[0];
    try {
      Error = !string.IsNullOrEmpty(file) ? RmRegisterResources(h, 1, new[] { file }, 0, null, 0, null)
                           : RmRegisterResources(h, 0, null, (uint)procs.Length, procs, 0, null);
      if (Error != 0) return new Info[0];
      Info[] list = null; uint needed, count = 0;
      Error = RmGetList(h, out needed, ref count, list, out Reasons);
      while (Error == 234) {
        count = needed; list = new Info[count];
        Error = RmGetList(h, out needed, ref count, list, out Reasons);
      }
      if (list == null) return new Info[0];
      Array.Resize(ref list, (int)count);
      return list;
    } finally { RmEndSession(h); }
  }
  public static bool Opens(int pid, uint access) {
    IntPtr h = OpenProcess(access, false, pid);
    if (h == IntPtr.Zero) return false;
    CloseHandle(h); return true;
  }
}
'@

$types = @{ 0 = 'Unknown'; 1 = 'MainWindow'; 2 = 'OtherWindow'; 3 = 'Service'; 4 = 'Explorer'; 5 = 'Console'; 1000 = 'Critical' }
function Reasons([uint32]$bits) {
  if ($bits -eq 0) { return 'none' }
  $names = 'PermissionDenied', 'SessionMismatch', 'CriticalProcess', 'CriticalService', 'DetectedSelf'
  (0..4 | Where-Object { $bits -band (1 -shl $_) } | ForEach-Object { $names[$_] }) -join '+'
}
# A secret may be in the arguments of an agent, so only the first one of a helper of Desk is shown.
function Role([int]$id) {
  $line = (Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue).CommandLine
  if ($line -match '(--desk-[a-z-]+)') { $Matches[1] } else { '' }
}

if (-not (Test-Path -LiteralPath $Exe)) { Write-Error "There is no $Exe. Give the path with -Exe."; exit 1 }
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
"File: $Exe"
"This window: administrator=$admin session=$([Diagnostics.Process]::GetCurrentProcess().SessionId)"

$found = [Rm]::Ask($Exe, $null)
"The question of the installer: error=$([Rm]::Error) processes=$($found.Count) reasons=$(Reasons ([Rm]::Reasons))"

$found | ForEach-Object {
  $one = $_
  $null = [Rm]::Ask($null, [Rm+Unique[]]@($one.Process))
  $id = $one.Process.Pid
  $process = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
  [pscustomobject]@{
    Pid = $id; Parent = $process.ParentProcessId; Program = $process.Name; Role = Role $id
    Type = $types[[int]$one.Type]; Service = $one.Service; Session = $one.Session
    ReasonsAlone = Reasons ([Rm]::Reasons)
    Terminate = [Rm]::Opens($id, 1); VmRead = [Rm]::Opens($id, 0x10); Query = [Rm]::Opens($id, 0x400)
  }
} | Format-Table -AutoSize | Out-String -Width 220

"All processes named desk.exe:"
Get-CimInstance Win32_Process -Filter "Name='desk.exe'" | ForEach-Object {
  [pscustomobject]@{ Pid = $_.ProcessId; Parent = $_.ParentProcessId; Role = Role $_.ProcessId; Session = $_.SessionId; Path = $_.ExecutablePath }
} | Format-Table -AutoSize | Out-String -Width 220
