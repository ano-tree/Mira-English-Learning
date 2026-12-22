// Build a Windows portable package + zip + self-extracting installer for Mira.
// Usage (from repo root): node scripts/package-windows.mjs [--out dist] [--no-dictionary] [--no-installer] [--python-deps <dir>]
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { buildUninstaller } from "./uninstaller/build-uninstaller.mjs"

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

const KEEP_LOCALES = new Set(["zh-CN.pak", "en-US.pak", "es.pak", "fr.pak", "pt-BR.pak", "pt-PT.pak"])
const OPTIONAL_RUNTIME_FILES = ["vk_swiftshader.dll", "vk_swiftshader_icd.json", "vulkan-1.dll", "dxcompiler.dll"]

function pruneElectronRuntime(productDir) {
  const localesDir = path.join(productDir, "locales")
  if (fs.existsSync(localesDir)) {
    for (const name of fs.readdirSync(localesDir)) {
      if (!KEEP_LOCALES.has(name)) fs.rmSync(path.join(localesDir, name), { force: true })
    }
  }
  for (const name of OPTIONAL_RUNTIME_FILES) {
    const file = path.join(productDir, name)
    if (fs.existsSync(file)) fs.rmSync(file, { force: true })
  }
}

function appendFileToFd(fd, file) {
  const source = fs.openSync(file, "r")
  const buffer = Buffer.allocUnsafe(4 * 1024 * 1024)
  try {
    let bytes
    while ((bytes = fs.readSync(source, buffer, 0, buffer.length, null)) > 0) {
      fs.writeSync(fd, buffer, 0, bytes)
    }
  } finally {
    fs.closeSync(source)
  }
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
  pruneElectronRuntime(productDir)
  const sevenZip = path.join(REPO, "apps", "desktop", "node_modules", "7zip-bin", "win", "x64", "7za.exe")
  const sfxModule = path.join(REPO, "scripts", "vendor", "7zsd_All_x64.sfx")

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
  copyDir(path.join(REPO, "packages", "core", "src"), path.join(appRoot, "packages", "core", "src"))
  fs.mkdirSync(path.join(appRoot, "scripts"), { recursive: true })
  fs.copyFileSync(
    path.join(REPO, "scripts", "import-custom-dictionary.py"),
    path.join(appRoot, "scripts", "import-custom-dictionary.py"),
  )
  for (const name of ["README.md", "LICENSE"]) {
    const source = path.join(REPO, name)
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(appRoot, name))
  }
  // Bundle the unpacked browser extension (runtime files only, whitelist) inside resources/app/extension.
  // Never copy user configs, tokens, keys or development artifacts.
  const extensionSource = path.join(REPO, "packages", "extension")
  const extensionDest = path.join(appRoot, "extension")
  const extensionFiles = []
  const extensionWhitelist = ["manifest.json", "background.js", "content.js", "options.css", "options.html", "options.js"]
  const extensionIconNames = ["icon16.png", "icon48.png", "icon128.png"]
  if (fs.existsSync(path.join(extensionSource, "manifest.json"))) {
    fs.mkdirSync(path.join(extensionDest, "icons"), { recursive: true })
    for (const name of extensionWhitelist) {
      const source = path.join(extensionSource, name)
      if (!fs.existsSync(source)) continue
      fs.copyFileSync(source, path.join(extensionDest, name))
      extensionFiles.push(name)
    }
    for (const name of extensionIconNames) {
      const source = path.join(extensionSource, "icons", name)
      if (!fs.existsSync(source)) continue
      fs.copyFileSync(source, path.join(extensionDest, "icons", name))
      extensionFiles.push(`icons/${name}`)
    }
  }
  const extensionIncluded = extensionFiles.includes("manifest.json")

  // Compile the standalone .NET Framework uninstaller next to Mira.exe (installed by Uninstall Mira.lnk/registry).
  let uninstaller = null
  try {
    uninstaller = buildUninstaller({
      repoRoot: REPO,
      outPath: path.join(productDir, "Uninstall Mira.exe"),
      version,
    })
    console.log(`[package] uninstaller built -> ${uninstaller.path} (${uninstaller.bytes} bytes)`)
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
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

  // Zip the portable folder (root folder included); 7za gives better compression than ZipFile.
  if (fs.existsSync(zipPath)) fs.rmSync(zipPath, { force: true })
  console.log(`[package] creating ${zipPath}`)
  if (fs.existsSync(sevenZip)) {
    execFileSync(sevenZip, ["a", "-tzip", "-mx=7", "-mm=Deflate", "-mfb=128", "-mpass=5", zipPath, productDirName], {
      cwd: outDir,
      stdio: "ignore",
      timeout: 600000,
    })
  } else {
    powershell(
      `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory(${psQuote(productDir)}, ${psQuote(zipPath)}, [System.IO.Compression.CompressionLevel]::Optimal, $true)`,
    )
  }

  let installerBuilt = false
  let installerError = ""
  const installerFormat = fs.existsSync(sevenZip) && fs.existsSync(sfxModule) ? "7z-sfx" : "none"
  if (withInstaller && installerFormat === "7z-sfx") {
    const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "el-sfx-"))
    const archivePath = path.join(stageDir, "payload.7z")
    try {
      fs.cpSync(productDir, path.join(stageDir, productDirName), { recursive: true })
      fs.copyFileSync(path.join(REPO, "scripts", "install-windows.ps1"), path.join(stageDir, "install.ps1"))
      writeFile(
        path.join(stageDir, "setup.cmd"),
        `@echo off\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -SourceDir "%~dp0${productDirName}"\r\n`,
      )
      console.log("[package] compressing installer payload (7z LZMA2) ...")
      execFileSync(
        sevenZip,
        ["a", "-t7z", "-m0=lzma2", "-mx=9", "-md=64m", "-mfb=273", "-ms=on", "-mmt=on", "-bsp0", archivePath, "*"],
        { cwd: stageDir, stdio: "ignore", timeout: 600000 },
      )
      if (fs.existsSync(setupExePath)) fs.rmSync(setupExePath, { force: true })
      console.log(`[package] building installer -> ${setupExePath}`)
      const fd = fs.openSync(setupExePath, "w")
      try {
        appendFileToFd(fd, sfxModule)
        const config = [
          ";!@Install@!UTF-8!",
          'Title="Mira Setup"',
          'GUIMode="2"',
          'OverwriteMode="2"',
          'ExtractTitle="Installing Mira"',
          'RunProgram="setup.cmd"',
          ";!@InstallEnd@!",
          "",
        ].join("\r\n")
        fs.writeSync(fd, Buffer.from(config, "utf8"))
        appendFileToFd(fd, archivePath)
      } finally {
        fs.closeSync(fd)
      }
      installerBuilt = fs.existsSync(setupExePath) && fs.statSync(setupExePath).size > 10 * 1024 * 1024
      if (!installerBuilt) installerError = "7z-sfx installer was not created correctly"
    } catch (error) {
      installerError = error instanceof Error ? error.message : String(error)
      console.warn(`[package] installer build failed: ${installerError}`)
    } finally {
      try { fs.rmSync(stageDir, { recursive: true, force: true }) } catch {}
    }
  } else if (withInstaller) {
    installerError = "7zip-bin or 7zsd_All_x64.sfx missing; run npm install in apps/desktop"
    console.warn(`[package] installer build skipped: ${installerError}`)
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
    extensionIncluded,
    extensionFiles,
    uninstallerBuilt: Boolean(uninstaller),
    uninstallerFile: uninstaller ? uninstaller.path : null,
    uninstallerBytes: uninstaller ? uninstaller.bytes : 0,
    installerBuilt,
    setupExePath: installerBuilt ? setupExePath : null,
    setupExeBytes: installerBuilt && fs.existsSync(setupExePath) ? fs.statSync(setupExePath).size : 0,
    installerFormat,
    installerError: installerError || undefined,
  }
  console.log(JSON.stringify(result, null, 2))
}

await main()
