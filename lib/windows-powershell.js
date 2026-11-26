// Windows PowerShell 定位。裸写 "powershell.exe" 会走 PATH 查找：装了 Chocolatey
// shim 的机器上，PATH 里的 powershell.exe 是转发到 PowerShell 7 的壳，其 PSHOME
// 只带 pwsh.exe、不带 powershell.exe。broker 脚本再拿 Join-Path $PSHOME
// 'powershell.exe' 去拉起助手，路径就指向不存在的文件，Win32_Process.Create 返回
// 9 (ERROR_PATH_NOT_FOUND)，换包整条链路静默失败。
// 所以固定用系统自带 Windows PowerShell 5.1 的绝对路径，找不到才退回 PATH 查找。
import path from "node:path";
import fs from "node:fs";

export const WINDOWS_POWERSHELL_CANDIDATES = (env = process.env) => {
  const root = env.SystemRoot || env.windir || "C:\\Windows";
  return [
    path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    path.join(root, "SysWOW64", "WindowsPowerShell", "v1.0", "powershell.exe"),
  ];
};

export function resolveWindowsPowerShell({ env = process.env, exists = (file) => fs.existsSync(file) } = {}) {
  for (const candidate of WINDOWS_POWERSHELL_CANDIDATES(env)) {
    try {
      if (candidate && exists(candidate)) return candidate;
    } catch {
      // 探测失败按不可用处理，继续下一个候选。
    }
  }
  return "powershell.exe";
}
