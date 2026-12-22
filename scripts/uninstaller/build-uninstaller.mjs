import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

/**
 * Compiles scripts/uninstaller/Uninstall.cs into a small standalone .NET Framework WinForms exe.
 * Requires csc.exe from .NET Framework 4.x (included with Windows 10/11) on the build machine.
 */
export function buildUninstaller({ repoRoot, outPath, version }) {
  const windir = process.env.WINDIR || process.env.SystemRoot || "C:\\Windows"
  const candidates = [
    path.join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    path.join(windir, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ]
  const csc = candidates.find((candidate) => fs.existsSync(candidate))
  if (!csc) {
    throw new Error(
      "C# compiler csc.exe (.NET Framework 4.x) not found. Windows 10/11 normally includes it; " +
        "install .NET Framework 4.x or build on a Windows machine with it.",
    )
  }
  const source = path.join(repoRoot, "scripts", "uninstaller", "Uninstall.cs")
  const manifest = path.join(repoRoot, "scripts", "uninstaller", "app.manifest")
  const icon = path.join(repoRoot, "apps", "desktop", "assets", "icon.ico")
  for (const required of [source, manifest, icon]) {
    if (!fs.existsSync(required)) throw new Error(`Uninstaller build input missing: ${required}`)
  }
  const normalizedVersion = String(version || "0.0.0").trim()
  if (!/^\d+\.\d+\.\d+$/.test(normalizedVersion)) {
    throw new Error(`Invalid version for uninstaller build: ${version}`)
  }
  const asmVersion = `${normalizedVersion}.0`
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mira-uninstaller-build-"))
  try {
    const versionFile = path.join(tmp, "AssemblyInfo.g.cs")
    fs.writeFileSync(
      versionFile,
      [
        "using System.Reflection;",
        "using System.Runtime.InteropServices;",
        '[assembly: AssemblyTitle("Mira Uninstaller")]',
        '[assembly: AssemblyDescription("Mira uninstaller")]',
        '[assembly: AssemblyProduct("Mira")]',
        '[assembly: AssemblyCompany("Mira")]',
        `[assembly: AssemblyVersion("${asmVersion}")]`,
        `[assembly: AssemblyFileVersion("${asmVersion}")]`,
        `[assembly: AssemblyInformationalVersion("${normalizedVersion}")]`,
        "[assembly: ComVisible(false)]",
        "",
      ].join("\n"),
      "utf8",
    )
    fs.mkdirSync(path.dirname(outPath), { recursive: true })
    const args = [
      "/nologo",
      "/target:winexe",
      "/optimize+",
      "/platform:anycpu",
      "/codepage:65001",
      `/out:${outPath}`,
      `/win32icon:${icon}`,
      `/win32manifest:${manifest}`,
      "/r:System.Windows.Forms.dll",
      "/r:System.Drawing.dll",
      "/r:System.Core.dll",
      source,
      versionFile,
    ]
    try {
      execFileSync(csc, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true })
    } catch (error) {
      const stderr = error && error.stderr ? String(error.stderr).trim() : ""
      const stdout = error && error.stdout ? String(error.stdout).trim() : ""
      throw new Error(`Uninstaller compile failed: ${stderr || stdout || (error instanceof Error ? error.message : String(error))}`)
    }
    if (!fs.existsSync(outPath)) throw new Error(`Uninstaller exe was not produced: ${outPath}`)
    return { path: outPath, bytes: fs.statSync(outPath).size, compiler: csc }
  } finally {
    try {
      fs.rmSync(tmp, { recursive: true, force: true })
    } catch {
      // ignore temp cleanup failure
    }
  }
}
