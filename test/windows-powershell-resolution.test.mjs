import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';

import { resolveWindowsPowerShell, WINDOWS_POWERSHELL_CANDIDATES } from '../lib/windows-powershell.js';
import { scheduleWindowsAsarHandoff } from '../lib/windows-asar-handoff.js';

// 本机环境事实（实测）：PATH 第 9 项是 Chocolatey shim
// C:\Users\DELL\.local\bin\powershell.exe，它转发到 PowerShell 7，
// 而 PS7 的 PSHOME 只有 pwsh.exe、没有 powershell.exe。
// 于是 broker 里 Join-Path $PSHOME 'powershell.exe' 指向不存在的文件，
// Win32_Process.Create 返回 9 (ERROR_PATH_NOT_FOUND)，换包整条链路静默失败。
// 这些用例钉住：定位必须走绝对路径，且不能退回单点 $PSHOME 拼接。

test('resolveWindowsPowerShell pins the absolute Windows PowerShell path', () => {
  const found = resolveWindowsPowerShell();
  assert.match(found, /[\\/]System32[\\/]WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/i);
  assert.equal(fs.existsSync(found), true, `解析结果必须真实存在: ${found}`);
});

test('resolveWindowsPowerShell honours SystemRoot then windir', () => {
  const seen = [];
  const env = { SystemRoot: 'D:\\WR' };
  resolveWindowsPowerShell({ env, exists: (f) => { seen.push(f); return false; } });
  assert.equal(seen.length, WINDOWS_POWERSHELL_CANDIDATES(env).length);
  assert.ok(seen.every((f) => f.startsWith('D:\\WR')), `候选必须来自 SystemRoot: ${seen.join(',')}`);
  const viaWindir = [];
  resolveWindowsPowerShell({ env: { windir: 'E:\\WW' }, exists: (f) => { viaWindir.push(f); return false; } });
  assert.ok(viaWindir.every((f) => f.startsWith('E:\\WW')), `SystemRoot 缺失时应退回 windir: ${viaWindir.join(',')}`);
});

test('resolveWindowsPowerShell falls back to PATH lookup only when nothing exists', () => {
  assert.equal(resolveWindowsPowerShell({ env: { SystemRoot: 'Z:\\nope' } }), 'powershell.exe');
  // 探测抛错不能把整个定位搞崩，也不能冒充成功路径。
  assert.equal(
    resolveWindowsPowerShell({ env: { SystemRoot: 'C:\\Windows' }, exists: () => { throw new Error('EPERM'); } }),
    'powershell.exe',
  );
});

test('resolveWindowsPowerShell picks the first existing candidate', () => {
  const picked = 'C:\\Windows\\SysWOW64\\WindowsPowerShell\\v1.0\\powershell.exe';
  assert.equal(
    resolveWindowsPowerShell({ env: { SystemRoot: 'C:\\Windows' }, exists: (f) => f === picked }),
    picked,
  );
});

// broker 本身也必须绝对定位：spawn('powershell.exe') 命中 shim 后 broker 就变成 PS7，
// 再拼 $PSHOME\powershell.exe 必然指向不存在的文件。
test('handoff broker is spawned by absolute path, never bare powershell.exe', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-broker-exe-'));
  try {
    const asar = path.join(dir, 'app.asar');
    fs.writeFileSync(asar, 'original archive');
    fs.mkdirSync(path.join(dir, 'app'));
    fs.writeFileSync(path.join(dir, 'app', 'package.json'), '{}');
    let captured;
    const fake = new EventEmitter();
    fake.unref = () => {};
    scheduleWindowsAsarHandoff({ exe: path.join(dir, 'DeepSeek Harness.exe'), asar }, {
      spawn(command, args, options) {
        captured = { command, args, options };
        return fake;
      },
    });
    assert.ok(captured, '必须调用注入的 spawn');
    assert.notEqual(captured.command, 'powershell.exe', '裸 powershell.exe 会被 Chocolatey shim 抢走');
    assert.match(captured.command, /[\\/]powershell\.exe$/i);
    assert.equal(fs.existsSync(captured.command), true, `broker 路径必须存在: ${captured.command}`);
    assert.equal(captured.args[0], '-NoProfile');
    assert.ok(Array.isArray(captured.args), '参数必须是数组，不能拼 shell 字符串');
    assert.equal(captured.options.shell, false);
    assert.equal(fs.readFileSync(asar, 'utf8'), 'original archive', '调度阶段不得触碰归档');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// 守卫：helper 侧的 PowerShell 可执行文件不能退回单点 $PSHOME 拼接，
// 否则 PS7 broker 下又会拼出不存在的路径（return=9 复发）。
test('handoff sources keep a fallback chain instead of a single $PSHOME guess', () => {
  const source = fs.readFileSync(
    fileURLToPath(new URL('../lib/windows-asar-handoff.js', import.meta.url)),
    'utf8',
  );
  assert.doesNotMatch(
    source,
    /^\s*\$exe=Join-Path \$PSHOME 'powershell\.exe'\s*$/m,
    '禁止无兜底的 $PSHOME 单点拼接',
  );
  assert.match(source, /Join-Path \$PSHOME 'pwsh\.exe'/, 'PS7 下必须能改用 pwsh.exe');
  assert.match(source, /System32\\WindowsPowerShell\\v1\.0\\powershell\.exe/, '必须保留 5.1 绝对路径兜底');
  assert.match(source, /Cannot resolve a PowerShell executable/, '全部候选失败时要有显式错误');
});
