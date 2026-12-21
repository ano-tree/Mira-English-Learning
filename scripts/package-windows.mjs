// Build a Windows portable package + zip + self-extracting installer for Mira.
// Usage (from repo root): node scripts/package-windows.mjs [--out dist] [--no-dictionary] [--no-installer] [--python-deps <dir>]
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, "..")

function argValue(name, fallback = "") {
  const index = process.argv.indexOf(name)
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1]
  return fallback
}
const hasFlag = (name) => process.argv.includes(name)

const outDir = path.resolve(REPO, argValue("--out", "dist"))
const withDictionary = !hasFlag("--no-dictionary")
const withInstaller = !hasFlag("--no-installer")
const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "apps", "desktop", "package.json"), "utf8"))
const version = String(pkg.version)
const productDirName = `Mira-v${version}-win-x64`
const productDir = path.join(outDir, productDirName)
const zipName = `${productDirName}.zip`
const zipPath = path.join(outDir, zipName)
const setupExeName = `Mira-Setup-${version}.exe`
const setupExePath = path.join(outDir, setupExeName)

function fail(message) {
  console.error(`[package] ${message}`)
  process.exit(1)
}

function copyDir(src, dest, filter) {
  fs.cpSync(src, dest, {
    recursive: true,
    force: true,
    filter: filter ? (source) => filter(source) : undefined,
  })
}

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content, "utf8")
}

function powershell(command) {
  return execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", command], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  })
}

function psQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

async function main() {
  const electronDist = path.join(REPO, "apps", "desktop", "node_modules", "electron", "dist")
  if (!fs.existsSync(path.join(electronDist, "electron.exe"))) {
    fail(`Electron runtime not found at ${electronDist}; run npm install in apps/desktop first.`)
  }
  if (!fs.existsSync(path.join(REPO, "apps", "desktop", "src", "main.mjs"))) fail("apps/desktop/src/main.mjs missing")

  fs.mkdirSync(outDir, { recursive: true })
  if (fs.existsSync(productDir)) fs.rmSync(productDir, { recursive: true, force: true })
  console.log(`[package] copying Electron runtime -> ${productDir}`)
  copyDir(electronDist, productDir)

  const defaultAppAsar = path.join(productDir, "resources", "default_app.asar")
  if (fs.existsSync(defaultAppAsar)) fs.rmSync(defaultAppAsar, { force: true })
  const exeSource = path.join(productDir, "electron.exe")
  const exeTarget = path.join(productDir, "Mira.exe")
  if (fs.existsSync(exeTarget)) fs.rmSync(exeTarget, { force: true })
  fs.renameSync(exeSource, exeTarget)

  // Keep the repo-relative layout inside resources/app so existing REPO_ROOT resolution works:
  // resources/app/apps/desktop/src/core -> ../../../.. = resources/app
  const appRoot = path.join(productDir, "resources", "app")
  fs.mkdirSync(appRoot, { recursive: true })
  copyDir(path.join(REPO, "apps", "desktop", "src"), path.join(appRoot, "apps", "desktop", "src"))
  copyDir(path.join(REPO, "apps", "desktop", "assets"), path.join(appRoot, "apps", "desktop", "assets"))
  copyDir(path.join(REPO, "packages", "plugin", "src", "core"), path.join(appRoot, "packages", "plugin", "src", "core"))
  fs.mkdirSync(path.join(appRoot, "scripts"), { recursive: true })
  fs.copyFileSync(
    path.join(REPO, "scripts", "import-custom-dictionary.py"),
    path.join(appRoot, "scripts", "import-custom-dictionary.py"),
  )
  for (const name of ["README.md", "LICENSE"]) {
    const source = path.join(REPO, name)
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(appRoot, name))
  }
  writeFile(
    path.join(appRoot, "package.json"),
    JSON.stringify(
      {
        name: "mira-desktop",
        version,
        private: true,
        type: "module",
        description: "Mira standalone desktop vocabulary and learning app (Electron).",
        main: "apps/desktop/src/main.mjs",
      },
      null,
      2,
    ),
  )

  let dictionaryIncluded = false
  const dictionarySource = path.join(REPO, "data", "dictionaries", "dictionary.sqlite")
  if (withDictionary && fs.existsSync(dictionarySource)) {
    const dest = path.join(appRoot, "data", "dictionaries", "dictionary.sqlite")
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(dictionarySource, dest)
    dictionaryIncluded = true
  }

  let pythonDepsIncluded = false
  const pythonDepsSource =
    argValue("--python-deps") ||
    process.env.MIRA_PYTHON_DEPS ||
    process.env.ENGLISH_LEARNING_PYTHON_DEPS ||
    path.join(REPO, "scripts", ".python-deps")
  if (pythonDepsSource && fs.existsSync(pythonDepsSource) && fs.statSync(pythonDepsSource).isDirectory()) {
    const dest = path.join(appRoot, "scripts", ".python-deps")
    if (path.resolve(pythonDepsSource) !== path.resolve(dest)) {
      copyDir(pythonDepsSource, dest)
      pythonDepsIncluded = true
    }
  }

  // Zip the portable folder (root folder included).
  if (fs.existsSync(zipPath)) fs.rmSync(zipPath, { force: true })
  console.log(`[package] creating ${zipPath}`)
  powershell(
    `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory(${psQuote(productDir)}, ${psQuote(zipPath)}, [System.IO.Compression.CompressionLevel]::Optimal, $true)`,
  )

  let installerBuilt = false
  let installerError = ""
  if (withInstaller) {
    // IExpress fails when SED/source/target paths contain spaces, so stage in the temp dir.
    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "el-iexpress-"))
    const tempExe = path.join(os.tmpdir(), `el-setup-${Date.now()}.exe`)
    if (fs.existsSync(tempExe)) fs.rmSync(tempExe, { force: true })
    fs.copyFileSync(zipPath, path.join(stageDir, zipName))
    fs.copyFileSync(path.join(REPO, "scripts", "install-windows.ps1"), path.join(stageDir, "install.ps1"))
    writeFile(
      path.join(stageDir, "setup.cmd"),
      `@echo off\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -ZipPath "%~dp0${zipName}"\r\n`,
    )
    const sedPath = path.join(stageDir, "package.sed")
    if (fs.existsSync(setupExePath)) fs.rmSync(setupExePath, { force: true })
    writeFile(
      sedPath,
      `[Version]
Class=IEXPRESS
SEDVersion=3
[Options]
PackagePurpose=InstallApp
ShowInstallProgramWindow=0
HideExtractAnimation=1
UseLongFileName=1
InsideCompressed=0
CAB_FixedSize=0
CAB_ResvCodeSigning=0
RebootMode=N
InstallPrompt=%InstallPrompt%
DisplayLicense=%DisplayLicense%
FinishMessage=%FinishMessage%
TargetName=%TargetName%
FriendlyName=%FriendlyName%
AppLaunched=%AppLaunched%
PostInstallCmd=%PostInstallCmd%
AdminQuietInstCmd=%AdminQuietInstCmd%
UserQuietInstCmd=%UserQuietInstCmd%
SourceFiles=SourceFiles
[Strings]
InstallPrompt=
DisplayLicense=
FinishMessage=
TargetName=${tempExe}
FriendlyName=Mira Setup ${version}
AppLaunched=cmd /c setup.cmd
PostInstallCmd=<None>
AdminQuietInstCmd=
UserQuietInstCmd=
[SourceFiles]
SourceFiles0=${stageDir}\\
[SourceFiles0]
setup.cmd=
install.ps1=
${zipName}=
`,
    )
    console.log(`[package] building installer -> ${setupExePath}`)
    let iexpressError = ""
    try {
      execFileSync("iexpress.exe", ["/N", "/Q", sedPath], { cwd: stageDir, stdio: "ignore", timeout: 300000 })
    } catch (error) {
      iexpressError = error instanceof Error ? error.message : String(error)
    }
    // iexpress.exe is a GUI-subsystem helper that can exit before the output exe is flushed.
    const sleepBuffer = new Int32Array(new SharedArrayBuffer(4))
    for (let i = 0; i < 480; i += 1) {
      if (fs.existsSync(tempExe) && fs.statSync(tempExe).size > 0) break
      Atomics.wait(sleepBuffer, 0, 0, 250)
    }
    if (fs.existsSync(tempExe) && fs.statSync(tempExe).size > 0) {
      fs.copyFileSync(tempExe, setupExePath)
      installerBuilt = true
    } else {
      installerError = iexpressError || "iexpress did not create the setup exe"
      console.warn(`[package] installer build skipped: ${installerError}`)
    }
    try {
      fs.rmSync(stageDir, { recursive: true, force: true })
      fs.rmSync(tempExe, { force: true })
    } catch {
      // ignore staging cleanup failure
    }
  }

  const result = {
    ok: true,
    version,
    productDir,
    zipPath,
    zipBytes: fs.statSync(zipPath).size,
    exePath: exeTarget,
    dictionaryIncluded,
    pythonDepsIncluded,
    installerBuilt,
    setupExePath: installerBuilt ? setupExePath : null,
    setupExeBytes: installerBuilt && fs.existsSync(setupExePath) ? fs.statSync(setupExePath).size : 0,
    installerError: installerError || undefined,
  }
  console.log(JSON.stringify(result, null, 2))
}

await main()
