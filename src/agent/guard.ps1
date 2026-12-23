# Puts an agent and everything it starts in one Windows job, so all of it can be stopped together.
# A parent and child list would miss a server whose parent has already exited.
# Talks to guard.ts over stdin and stdout: prints "ready", reads the agent's pid, prints "attached",
# waits for the next line, stops the job and prints "left <count>".
# If the runner dies, this script ends too, and Windows stops the job when its handle closes.
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class AgentJob {
  [StructLayout(LayoutKind.Sequential)] struct Limits {
    public long PerProcessTime, PerJobTime; public uint Flags; public UIntPtr MinSet, MaxSet;
    public uint ActiveLimit; public UIntPtr Affinity; public uint Priority, Scheduling;
    public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
    public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
  }
  [StructLayout(LayoutKind.Sequential)] struct Accounting {
    public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
    public uint PageFaults, Total, Active, Terminated;
  }
  [DllImport("kernel32", SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr security, string name);
  [DllImport("kernel32", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Limits info, int size);
  [DllImport("kernel32", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting info, int size, IntPtr used);
  [DllImport("kernel32", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32")] static extern bool CloseHandle(IntPtr handle);

  const uint KillOnClose = 0x2000, SetQuotaAndTerminate = 0x101;
  static IntPtr job;

  static void Check(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }

  public static void Create() {
    job = CreateJobObject(IntPtr.Zero, null);
    Check(job != IntPtr.Zero);
    var limits = new Limits { Flags = KillOnClose };
    Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits)));
  }
  public static void Attach(int pid) {
    var process = OpenProcess(SetQuotaAndTerminate, false, pid);
    Check(process != IntPtr.Zero);
    try { Check(AssignProcessToJobObject(job, process)); } finally { CloseHandle(process); }
  }
  public static uint Active() {
    Accounting info;
    Check(QueryInformationJobObject(job, 1, out info, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero));
    return info.Active;
  }
  public static void Stop() { Check(TerminateJobObject(job, 1)); }
}
'@

function Wait-Empty([int]$Seconds) {
  $until = (Get-Date).AddSeconds($Seconds)
  while ([AgentJob]::Active() -gt 0 -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 50 }
}

[AgentJob]::Create()
[Console]::Out.WriteLine('ready')
$agent = [Console]::In.ReadLine()
if (-not $agent) { exit }
[AgentJob]::Attach([int]$agent)
[Console]::Out.WriteLine('attached')
$null = [Console]::In.ReadLine()

# Programs that are already closing are not leftovers.
Wait-Empty 2
$left = [AgentJob]::Active()
if ($left -gt 0) {
  [AgentJob]::Stop()
  # A stopped program keeps its files open until it is fully gone.
  Wait-Empty 10
}
[Console]::Out.WriteLine("left $left")
