// Working sets are not private bytes: shared pages can be counted by several processes.
// Never read or log process command lines; only count descendants of our test Electron PID.
import * as NodeChildProcess from "node:child_process";
const { execFileSync } = NodeChildProcess;
export function measureTree(pid) {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- This optional measurement uses Windows process counters.
  if (process.platform !== "win32") return { unavailable: "Windows process-tree sampler" };
  const script = `$rows=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,WorkingSetSize);$ids=New-Object 'System.Collections.Generic.HashSet[int]';[void]$ids.Add([int]$env:LC_BENCH_PID);do{$prev=$ids.Count;foreach($r in $rows){if($ids.Contains([int]$r.ParentProcessId)){[void]$ids.Add([int]$r.ProcessId)}}}while($prev -ne $ids.Count);$rows|Where-Object {$ids.Contains([int]$_.ProcessId)}|Group-Object Name|ForEach-Object {[pscustomobject]@{name=$_.Name;processes=$_.Count;workingSetMiB=[math]::Round((($_.Group|Measure-Object -Property WorkingSetSize -Sum).Sum/1MB),1)}}|ConvertTo-Json -Compress`;
  return JSON.parse(
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      windowsHide: true,
      env: { ...process.env, LC_BENCH_PID: String(pid) },
      encoding: "utf8",
      timeout: 30000,
    }),
  );
}
