using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace MiraUninstaller
{
    internal sealed class DataTarget
    {
        public string Path;
        public string Label;
        public bool RequireMarker;
        public List<string> EnvVars = new List<string>();
    }

    internal sealed class UninstallOutcome
    {
        public bool AppRemoved;
        public bool DeleteDataRequested;
        public readonly List<string> Info = new List<string>();
        public readonly List<string> DeletedData = new List<string>();
        public readonly List<string> SkippedData = new List<string>();
        public readonly List<string> Errors = new List<string>();

        public bool HasErrors
        {
            get { return Errors.Count > 0; }
        }

        public void AddInfo(string text)
        {
            Info.Add(text);
        }

        public void AddDeleted(string path)
        {
            DeletedData.Add(path);
        }

        public void AddSkipped(string path, string reason)
        {
            SkippedData.Add(path + " — " + reason);
        }

        public void AddError(string text)
        {
            Errors.Add(text);
        }
    }

    internal sealed class DataSelection
    {
        public readonly List<DataTarget> Targets = new List<DataTarget>();
        private readonly HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        private static string EnvTrim(string name)
        {
            string value = Environment.GetEnvironmentVariable(name);
            return string.IsNullOrEmpty(value) ? "" : value.Trim();
        }

        private static string AppDataDir()
        {
            string env = EnvTrim("APPDATA");
            if (!string.IsNullOrEmpty(env)) return env;
            return Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
        }

        private void AddTarget(string rawPath, string label, bool requireMarker, List<string> envVars)
        {
            if (string.IsNullOrEmpty(rawPath)) return;
            string full;
            try
            {
                full = Path.GetFullPath(rawPath).TrimEnd('\\');
            }
            catch
            {
                return;
            }
            if (string.IsNullOrEmpty(full)) return;
            string key = full.ToLowerInvariant();
            if (seen.Contains(key)) return;
            seen.Add(key);
            DataTarget target = new DataTarget();
            target.Path = full;
            target.Label = label;
            target.RequireMarker = requireMarker;
            if (envVars != null) target.EnvVars.AddRange(envVars);
            Targets.Add(target);
        }

        public static DataSelection Build()
        {
            DataSelection selection = new DataSelection();
            string appData = AppDataDir();
            // Default app-specific locations (matching apps/desktop/src/core/paths.ts and main.mjs).
            selection.AddTarget(Path.Combine(appData, "Mira"), "学习数据（默认位置）", false, null);
            selection.AddTarget(Path.Combine(appData, "mira-desktop"), "Electron 配置与加密状态", false, null);
            // Legacy app-specific locations from earlier builds; only deleted when they look like app data.
            selection.AddTarget(Path.Combine(appData, "english-learning-desktop"), "旧版 Electron 配置（如存在）", true, null);
            selection.AddTarget(Path.Combine(appData, "EnglishLearning"), "旧版学习数据（如存在）", true, null);

            string custom = EnvTrim("MIRA_DATA_DIR");
            List<string> envVars = new List<string>();
            if (!string.IsNullOrEmpty(custom))
            {
                envVars.Add("MIRA_DATA_DIR");
                if (ResolveEnvPath("ENGLISH_LEARNING_DATA_DIR") == Path.GetFullPath(custom).TrimEnd('\\'))
                {
                    envVars.Add("ENGLISH_LEARNING_DATA_DIR");
                }
            }
            else
            {
                custom = EnvTrim("ENGLISH_LEARNING_DATA_DIR");
                if (!string.IsNullOrEmpty(custom)) envVars.Add("ENGLISH_LEARNING_DATA_DIR");
            }
            if (!string.IsNullOrEmpty(custom))
            {
                selection.AddTarget(custom, "环境变量指定的数据目录", true, envVars);
            }
            return selection;
        }

        private static string ResolveEnvPath(string name)
        {
            string value = EnvTrim(name);
            if (string.IsNullOrEmpty(value)) return "";
            try
            {
                return Path.GetFullPath(value).TrimEnd('\\');
            }
            catch
            {
                return "";
            }
        }

        public List<DataTarget> ExistingTargets()
        {
            List<DataTarget> list = new List<DataTarget>();
            foreach (DataTarget target in Targets)
            {
                if (Directory.Exists(target.Path) || File.Exists(target.Path)) list.Add(target);
            }
            return list;
        }

        public string DescribeExistingTargets()
        {
            List<DataTarget> existing = ExistingTargets();
            if (existing.Count == 0) return "（当前没有找到本地数据目录）";
            StringBuilder sb = new StringBuilder();
            foreach (DataTarget target in existing)
            {
                sb.AppendLine(target.Path);
            }
            return sb.ToString().TrimEnd();
        }
    }

    internal static class PathSafety
    {
        public static bool IsSameOrInside(string path, string root)
        {
            if (string.IsNullOrEmpty(path) || string.IsNullOrEmpty(root)) return false;
            try
            {
                string p = Path.GetFullPath(path).TrimEnd('\\');
                string r = Path.GetFullPath(root).TrimEnd('\\');
                if (string.Equals(p, r, StringComparison.OrdinalIgnoreCase)) return true;
                return p.StartsWith(r + "\\", StringComparison.OrdinalIgnoreCase);
            }
            catch
            {
                return false;
            }
        }

        private static string Norm(string path)
        {
            try
            {
                return Path.GetFullPath(path).TrimEnd('\\');
            }
            catch
            {
                return "";
            }
        }

        public static bool IsDangerousRoot(string path)
        {
            string p = Norm(path);
            if (string.IsNullOrEmpty(p)) return true;
            string root = Norm(Path.GetPathRoot(p));
            if (string.Equals(p, root, StringComparison.OrdinalIgnoreCase)) return true;
            string[] protectedDirs = new string[]
            {
                Environment.GetFolderPath(Environment.SpecialFolder.Windows),
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
                Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
                Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory)
            };
            foreach (string protectedDir in protectedDirs)
            {
                string pd = Norm(protectedDir);
                if (string.IsNullOrEmpty(pd)) continue;
                if (string.Equals(p, pd, StringComparison.OrdinalIgnoreCase)) return true;
                // Refuse a directory that is an ancestor of a protected system/user location.
                if (pd.StartsWith(p + "\\", StringComparison.OrdinalIgnoreCase)) return true;
            }
            return false;
        }

        public static bool LooksLikeMiraDataDir(string dir)
        {
            if (!Directory.Exists(dir)) return false;
            try
            {
                if (File.Exists(Path.Combine(dir, "english-learning.sqlite"))) return true;
                if (File.Exists(Path.Combine(dir, "secrets", "ai-keys.json"))) return true;
                if (File.Exists(Path.Combine(dir, "logs", "app.log"))) return true;
                string backups = Path.Combine(dir, "backups");
                if (Directory.Exists(backups))
                {
                    if (Directory.GetFiles(backups, "english-learning-*.db").Length > 0) return true;
                }
                if (Directory.Exists(Path.Combine(dir, "dictionaries"))) return true;
            }
            catch
            {
                // treat permission/read errors as unrecognized (safer)
            }
            return false;
        }

        public static void DeleteDirectorySafe(string dir)
        {
            if (!Directory.Exists(dir)) return;
            foreach (string file in Directory.GetFiles(dir))
            {
                FileAttributes attrs = File.GetAttributes(file);
                if ((attrs & FileAttributes.ReadOnly) != 0)
                {
                    File.SetAttributes(file, attrs & ~FileAttributes.ReadOnly);
                }
                File.Delete(file);
            }
            foreach (string sub in Directory.GetDirectories(dir))
            {
                FileAttributes attrs = File.GetAttributes(sub);
                if ((attrs & FileAttributes.ReparsePoint) != 0)
                {
                    // Delete the junction/symlink itself, never its target.
                    Directory.Delete(sub, false);
                    continue;
                }
                DeleteDirectorySafe(sub);
            }
            Directory.Delete(dir, false);
        }
    }

    internal static class UninstallerEngine
    {
        public const string RegistrySubKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Mira";

        private static string RegString(RegistryKey key, string name)
        {
            if (key == null) return "";
            object value = key.GetValue(name);
            return value == null ? "" : Convert.ToString(value).Trim();
        }

        private static string GetShortcutLocation(string lnkPath)
        {
            if (!File.Exists(lnkPath)) return "";
            try
            {
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                if (shellType == null) return "";
                object shell = Activator.CreateInstance(shellType);
                object shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
                Type scType = shortcut.GetType();
                object target = scType.InvokeMember("TargetPath", BindingFlags.GetProperty, null, shortcut, null);
                object workdir = scType.InvokeMember("WorkingDirectory", BindingFlags.GetProperty, null, shortcut, null);
                return Convert.ToString(target) + "|" + Convert.ToString(workdir);
            }
            catch
            {
                return "";
            }
        }

        private static bool ShortcutBelongsToInstall(string lnkPath, string installDir)
        {
            string loc = GetShortcutLocation(lnkPath);
            if (string.IsNullOrEmpty(loc)) return false;
            string[] parts = loc.Split('|');
            foreach (string part in parts)
            {
                if (!string.IsNullOrEmpty(part) && PathSafety.IsSameOrInside(part, installDir)) return true;
            }
            return false;
        }

        private static void DeleteShortcutIfOwned(string lnkPath, string installDir, UninstallOutcome outcome, string label)
        {
            if (string.IsNullOrEmpty(lnkPath) || !File.Exists(lnkPath)) return;
            if (!ShortcutBelongsToInstall(lnkPath, installDir))
            {
                outcome.AddInfo(label + " 未删除（指向其他位置）：" + lnkPath);
                return;
            }
            try
            {
                File.Delete(lnkPath);
                outcome.AddInfo(label + " 已删除：" + lnkPath);
            }
            catch (Exception ex)
            {
                outcome.AddError("无法删除快捷方式 " + lnkPath + "：" + ex.Message);
            }
        }

        private static void StopMiraProcesses(string installDir, UninstallOutcome outcome)
        {
            Process[] processes;
            try
            {
                processes = Process.GetProcessesByName("Mira");
            }
            catch
            {
                return;
            }
            foreach (Process proc in processes)
            {
                try
                {
                    string exePath = "";
                    try
                    {
                        exePath = proc.MainModule.FileName;
                    }
                    catch
                    {
                        continue;
                    }
                    if (!PathSafety.IsSameOrInside(exePath, installDir))
                    {
                        // Never touch a portable/dev copy installed elsewhere.
                        continue;
                    }
                    int pid = proc.Id;
                    try
                    {
                        string taskkill = Path.Combine(Environment.SystemDirectory, "taskkill.exe");
                        ProcessStartInfo psi = new ProcessStartInfo(taskkill, "/PID " + pid + " /T /F");
                        psi.CreateNoWindow = true;
                        psi.UseShellExecute = false;
                        psi.WindowStyle = ProcessWindowStyle.Hidden;
                        using (Process killer = Process.Start(psi))
                        {
                            if (killer != null) killer.WaitForExit(4000);
                        }
                    }
                    catch
                    {
                        try { proc.Kill(); } catch { }
                    }
                    try
                    {
                        if (!proc.HasExited) proc.WaitForExit(2500);
                    }
                    catch { }
                    outcome.AddInfo("已关闭正在运行的 Mira 进程（PID " + pid + "）。");
                }
                catch
                {
                    // Ignore protected/transient process inspection failures.
                }
                finally
                {
                    try { proc.Dispose(); } catch { }
                }
            }
            Thread.Sleep(350);
        }

        private static void DeleteInstallDir(string installDir, UninstallOutcome outcome)
        {
            Exception last = null;
            for (int attempt = 0; attempt < 10; attempt++)
            {
                try
                {
                    if (!Directory.Exists(installDir))
                    {
                        outcome.AppRemoved = true;
                        return;
                    }
                    PathSafety.DeleteDirectorySafe(installDir);
                    if (!Directory.Exists(installDir))
                    {
                        outcome.AppRemoved = true;
                        outcome.AddInfo("安装目录已删除：" + installDir);
                        return;
                    }
                }
                catch (Exception ex)
                {
                    last = ex;
                }
                Thread.Sleep(350);
            }
            outcome.AppRemoved = false;
            outcome.AddError("无法完全删除安装目录（请先退出 Mira 后重试）：" + installDir + (last != null ? " — " + last.Message : ""));
        }

        private static void DeleteDataTarget(DataTarget target, UninstallOutcome outcome)
        {
            string path = target.Path;
            if (!Directory.Exists(path) && !File.Exists(path))
            {
                return;
            }
            if (PathSafety.IsDangerousRoot(path))
            {
                outcome.AddSkipped(path, "位于系统/用户敏感位置，为了安全未自动删除");
                return;
            }
            if (target.RequireMarker && !PathSafety.LooksLikeMiraDataDir(path))
            {
                outcome.AddSkipped(path, "未检测到 Mira 数据，为了安全未自动删除");
                return;
            }
            try
            {
                if (Directory.Exists(path))
                {
                    PathSafety.DeleteDirectorySafe(path);
                }
                else if (File.Exists(path))
                {
                    File.Delete(path);
                }
                if (Directory.Exists(path) || File.Exists(path))
                {
                    outcome.AddError("删除数据目录后仍存在：" + path);
                    return;
                }
                outcome.AddDeleted(path);
                if (target.EnvVars.Count > 0)
                {
                    foreach (string varName in target.EnvVars)
                    {
                        try
                        {
                            string persisted = "";
                            using (RegistryKey envKey = Registry.CurrentUser.OpenSubKey("Environment", false))
                            {
                                if (envKey != null)
                                {
                                    object persistedValue = envKey.GetValue(varName);
                                    if (persistedValue != null) persisted = Convert.ToString(persistedValue).Trim();
                                }
                            }
                            if (string.IsNullOrEmpty(persisted)) continue;
                            string resolved = Path.GetFullPath(persisted).TrimEnd('\\');
                            if (string.Equals(resolved, path, StringComparison.OrdinalIgnoreCase))
                            {
                                using (RegistryKey envKey = Registry.CurrentUser.OpenSubKey("Environment", true))
                                {
                                    if (envKey != null) envKey.DeleteValue(varName, false);
                                }
                                try { Environment.SetEnvironmentVariable(varName, null, EnvironmentVariableTarget.Process); } catch { }
                                BroadcastEnvironmentChange();
                                outcome.AddInfo("已移除用户环境变量 " + varName + "（指向已删除的数据目录）。");
                            }
                        }
                        catch
                        {
                            // Env cleanup failure must not undo the rest of the data deletion.
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                outcome.AddError("无法删除数据目录 " + path + "：" + ex.Message);
            }
        }

        [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Auto)]
        private static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint msg, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);

        private static void BroadcastEnvironmentChange()
        {
            try
            {
                UIntPtr result;
                SendMessageTimeout(new IntPtr(0xffff), 0x001A, UIntPtr.Zero, "Environment", 2, 1000, out result);
            }
            catch
            {
                // Optional Explorer refresh only.
            }
        }

        public static UninstallOutcome Run(string installDir, DataSelection selection, bool deleteData)
        {
            UninstallOutcome outcome = new UninstallOutcome();
            outcome.DeleteDataRequested = deleteData;
            installDir = Path.GetFullPath(installDir).TrimEnd('\\');

            RegistryKey regKey = null;
            try { regKey = Registry.CurrentUser.OpenSubKey(RegistrySubKey, false); } catch { }
            string recordedLocation = RegString(regKey, "InstallLocation");
            string desktopShortcut = RegString(regKey, "DesktopShortcut");
            string startMenuFolder = RegString(regKey, "StartMenuFolder");
            string startMenuShortcut = RegString(regKey, "StartMenuShortcut");
            string uninstallShortcut = RegString(regKey, "UninstallShortcut");
            if (regKey != null) regKey.Close();

            string desktopDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            string programsDir = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
            if (string.IsNullOrEmpty(desktopShortcut)) desktopShortcut = Path.Combine(desktopDir, "Mira.lnk");
            if (string.IsNullOrEmpty(startMenuFolder)) startMenuFolder = Path.Combine(programsDir, "Mira");
            if (string.IsNullOrEmpty(startMenuShortcut)) startMenuShortcut = Path.Combine(startMenuFolder, "Mira.lnk");
            if (string.IsNullOrEmpty(uninstallShortcut)) uninstallShortcut = Path.Combine(startMenuFolder, "Uninstall Mira.lnk");

            StopMiraProcesses(installDir, outcome);

            DeleteShortcutIfOwned(desktopShortcut, installDir, outcome, "桌面快捷方式");
            DeleteShortcutIfOwned(startMenuShortcut, installDir, outcome, "开始菜单快捷方式");
            DeleteShortcutIfOwned(uninstallShortcut, installDir, outcome, "卸载快捷方式");
            if (!string.IsNullOrEmpty(startMenuFolder) && Directory.Exists(startMenuFolder))
            {
                try
                {
                    if (Directory.GetFileSystemEntries(startMenuFolder).Length == 0)
                    {
                        Directory.Delete(startMenuFolder, false);
                        outcome.AddInfo("开始菜单文件夹已删除：" + startMenuFolder);
                    }
                    else
                    {
                        outcome.AddInfo("开始菜单文件夹仍有其他文件，已保留：" + startMenuFolder);
                    }
                }
                catch (Exception ex)
                {
                    outcome.AddError("无法删除开始菜单文件夹 " + startMenuFolder + "：" + ex.Message);
                }
            }

            if (regKey != null)
            {
                bool locationMatches = false;
                if (string.IsNullOrEmpty(recordedLocation))
                {
                    locationMatches = true;
                }
                else
                {
                    try
                    {
                        locationMatches = string.Equals(
                            Path.GetFullPath(recordedLocation).TrimEnd('\\'),
                            installDir,
                            StringComparison.OrdinalIgnoreCase);
                    }
                    catch
                    {
                        locationMatches = false;
                    }
                }
                if (locationMatches)
                {
                    try
                    {
                        Registry.CurrentUser.DeleteSubKeyTree(RegistrySubKey, false);
                        outcome.AddInfo("Windows 卸载注册表项已删除。");
                    }
                    catch (Exception ex)
                    {
                        outcome.AddError("无法删除卸载注册表项：" + ex.Message);
                    }
                }
                else
                {
                    outcome.AddInfo("卸载注册表项属于其他安装位置，未删除：" + recordedLocation);
                }
            }

            DeleteInstallDir(installDir, outcome);

            if (deleteData)
            {
                if (!outcome.AppRemoved)
                {
                    outcome.AddError("安装目录未能完全删除，已保留本地数据，请修复后重试。");
                }
                else
                {
                    foreach (DataTarget target in selection.Targets)
                    {
                        DeleteDataTarget(target, outcome);
                    }
                }
            }
            else
            {
                outcome.AddInfo("学习数据已保留。重新安装 Mira 后可继续使用。");
            }
            outcome.AddInfo("浏览器扩展不会被自动移除；请在 Edge / Chrome 的扩展管理页手动移除 Mira 扩展。");
            return outcome;
        }
    }

    internal sealed class ConfirmDeleteAllForm : Form
    {
        public ConfirmDeleteAllForm(DataSelection selection)
        {
            Text = "确认删除全部本地数据";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterParent;
            Font = new Font("Microsoft YaHei UI", 10.5F, FontStyle.Regular, GraphicsUnit.Point);
            AutoScaleDimensions = new SizeF(96F, 96F);
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(860, 610);
            BackColor = Color.FromArgb(252, 250, 243);

            Label title = new Label();
            title.Text = "确定要删除全部本地数据吗？";
            title.Font = new Font("Microsoft YaHei UI", 16F, FontStyle.Bold, GraphicsUnit.Point);
            title.ForeColor = Color.FromArgb(159, 58, 42);
            title.AutoSize = true;
            title.Location = new Point(30, 24);
            Controls.Add(title);

            Label warning = new Label();
            warning.Text = "选中的本地数据将被永久删除，无法恢复。建议先备份需要保留的学习记录。";
            warning.AutoSize = false;
            warning.Size = new Size(800, 58);
            warning.Location = new Point(30, 70);
            warning.ForeColor = Color.FromArgb(60, 52, 44);
            Controls.Add(warning);

            Label listLabel = new Label();
            listLabel.Text = "将删除以下本地数据路径：";
            listLabel.AutoSize = true;
            listLabel.Location = new Point(30, 142);
            Controls.Add(listLabel);

            TextBox list = new TextBox();
            list.Multiline = true;
            list.ReadOnly = true;
            list.ScrollBars = ScrollBars.Vertical;
            list.BackColor = Color.White;
            list.Font = new Font("Consolas", 10.5F, FontStyle.Regular, GraphicsUnit.Point);
            list.Location = new Point(30, 170);
            list.Size = new Size(800, 270);
            list.Text = selection.DescribeExistingTargets();
            list.TabStop = false;
            Controls.Add(list);

            Label note = new Label();
            note.Text = "浏览器扩展不会自动移除，请稍后在浏览器扩展管理页手动移除。";
            note.AutoSize = false;
            note.Size = new Size(800, 28);
            note.Location = new Point(30, 458);
            note.ForeColor = Color.FromArgb(107, 98, 120);
            Controls.Add(note);

            Button confirm = new Button();
            confirm.Text = "删除全部数据并卸载";
            confirm.Font = new Font("Microsoft YaHei UI", 10.5F, FontStyle.Bold, GraphicsUnit.Point);
            confirm.ForeColor = Color.White;
            confirm.BackColor = Color.FromArgb(159, 58, 42);
            confirm.FlatStyle = FlatStyle.Flat;
            confirm.FlatAppearance.BorderSize = 0;
            confirm.Size = new Size(250, 50);
            confirm.Location = new Point(30, 515);
            confirm.DialogResult = DialogResult.OK;
            Controls.Add(confirm);

            Button cancel = new Button();
            cancel.Text = "取消";
            cancel.Font = new Font("Microsoft YaHei UI", 10.5F, FontStyle.Regular, GraphicsUnit.Point);
            cancel.Size = new Size(140, 50);
            cancel.Location = new Point(690, 515);
            cancel.DialogResult = DialogResult.Cancel;
            Controls.Add(cancel);

            CancelButton = cancel;
            AcceptButton = cancel;
            Shown += delegate
            {
                try
                {
                    cancel.Focus();
                    list.Select(0, 0);
                }
                catch { }
            };
        }
    }

    internal sealed class UninstallerForm : Form
    {
        private readonly string installDir;
        private readonly DataSelection selection;
        private readonly string version;
        private Panel choicePanel;
        private Panel resultPanel;
        private Label resultTitle;
        private TextBox resultBox;
        private Button closeButton;

        public UninstallerForm(string installDir, string version)
        {
            this.installDir = installDir;
            this.version = version;
            this.selection = DataSelection.Build();

            Text = "卸载 Mira";
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            Font = new Font("Microsoft YaHei UI", 10.5F, FontStyle.Regular, GraphicsUnit.Point);
            AutoScaleDimensions = new SizeF(96F, 96F);
            AutoScaleMode = AutoScaleMode.Dpi;
            ClientSize = new Size(900, 690);
            BackColor = Color.FromArgb(244, 240, 229);

            BuildChoicePanel();
            BuildResultPanel();
            Controls.Add(choicePanel);
            Controls.Add(resultPanel);
            resultPanel.Visible = false;
        }

        private void BuildChoicePanel()
        {
            choicePanel = new Panel();
            choicePanel.Dock = DockStyle.Fill;
            choicePanel.BackColor = Color.FromArgb(244, 240, 229);

            Label title = new Label();
            title.Text = "卸载 Mira";
            title.Font = new Font("Microsoft YaHei UI", 22F, FontStyle.Bold, GraphicsUnit.Point);
            title.AutoSize = true;
            title.Location = new Point(38, 28);
            title.ForeColor = Color.FromArgb(37, 34, 52);
            choicePanel.Controls.Add(title);

            Label versionLabel = new Label();
            versionLabel.Text = "版本 " + version;
            versionLabel.AutoSize = true;
            versionLabel.Location = new Point(42, 88);
            versionLabel.ForeColor = Color.FromArgb(107, 98, 120);
            choicePanel.Controls.Add(versionLabel);

            Label desc = new Label();
            desc.Text = "请选择卸载方式。\r\n\r\n「保留学习数据」只删除程序文件、快捷方式和卸载登记，历史记录、学习目标、设置与词库仍保留在本机。\r\n\r\n「删除全部本地数据」会在卸载程序后永久删除 Mira 的本地数据目录，无法恢复。";
            desc.AutoSize = false;
            desc.Size = new Size(820, 210);
            desc.Location = new Point(40, 124);
            desc.ForeColor = Color.FromArgb(37, 34, 52);
            choicePanel.Controls.Add(desc);

            Button keep = new Button();
            keep.Text = "卸载（保留学习数据）";
            keep.Font = new Font("Microsoft YaHei UI", 10.5F, FontStyle.Bold, GraphicsUnit.Point);
            keep.BackColor = Color.FromArgb(67, 56, 202);
            keep.ForeColor = Color.White;
            keep.FlatStyle = FlatStyle.Flat;
            keep.FlatAppearance.BorderSize = 0;
            keep.Size = new Size(350, 58);
            keep.Location = new Point(40, 366);
            keep.Click += delegate { RunUninstall(false); };
            choicePanel.Controls.Add(keep);

            Button deleteAll = new Button();
            deleteAll.Text = "卸载并删除全部本地数据";
            deleteAll.Font = new Font("Microsoft YaHei UI", 10.5F, FontStyle.Bold, GraphicsUnit.Point);
            deleteAll.BackColor = Color.White;
            deleteAll.ForeColor = Color.FromArgb(159, 58, 42);
            deleteAll.FlatStyle = FlatStyle.Flat;
            deleteAll.FlatAppearance.BorderColor = Color.FromArgb(159, 58, 42);
            deleteAll.Size = new Size(370, 58);
            deleteAll.Location = new Point(410, 366);
            deleteAll.Click += delegate { ConfirmDeleteAll(); };
            choicePanel.Controls.Add(deleteAll);

            Button cancel = new Button();
            cancel.Text = "取消";
            cancel.Font = new Font("Microsoft YaHei UI", 10.5F, FontStyle.Regular, GraphicsUnit.Point);
            cancel.Size = new Size(140, 46);
            cancel.Location = new Point(720, 596);
            cancel.Click += delegate { Close(); };
            choicePanel.Controls.Add(cancel);
            CancelButton = cancel;

            Label foot = new Label();
            foot.Text = "浏览器扩展需在 Edge / Chrome 的扩展管理页手动移除。";
            foot.AutoSize = false;
            foot.Size = new Size(650, 56);
            foot.Location = new Point(40, 590);
            foot.ForeColor = Color.FromArgb(107, 98, 120);
            choicePanel.Controls.Add(foot);
        }

        private void BuildResultPanel()
        {
            resultPanel = new Panel();
            resultPanel.Dock = DockStyle.Fill;
            resultPanel.BackColor = Color.FromArgb(244, 240, 229);

            resultTitle = new Label();
            resultTitle.Text = "卸载完成";
            resultTitle.Font = new Font("Microsoft YaHei UI", 18F, FontStyle.Bold, GraphicsUnit.Point);
            resultTitle.AutoSize = true;
            resultTitle.Location = new Point(38, 28);
            resultTitle.ForeColor = Color.FromArgb(37, 34, 52);
            resultPanel.Controls.Add(resultTitle);

            resultBox = new TextBox();
            resultBox.Multiline = true;
            resultBox.ReadOnly = true;
            resultBox.ScrollBars = ScrollBars.Vertical;
            resultBox.BackColor = Color.White;
            resultBox.Font = new Font("Microsoft YaHei UI", 10.5F, FontStyle.Regular, GraphicsUnit.Point);
            resultBox.Location = new Point(40, 90);
            resultBox.Size = new Size(820, 486);
            resultPanel.Controls.Add(resultBox);

            closeButton = new Button();
            closeButton.Text = "关闭";
            closeButton.Font = new Font("Microsoft YaHei UI", 10.5F, FontStyle.Bold, GraphicsUnit.Point);
            closeButton.Size = new Size(140, 46);
            closeButton.Location = new Point(720, 606);
            closeButton.Click += delegate { Close(); };
            resultPanel.Controls.Add(closeButton);
            AcceptButton = closeButton;
        }

        private void ConfirmDeleteAll()
        {
            using (ConfirmDeleteAllForm confirm = new ConfirmDeleteAllForm(selection))
            {
                if (confirm.ShowDialog(this) == DialogResult.OK)
                {
                    RunUninstall(true);
                }
            }
        }

        private void RunUninstall(bool deleteData)
        {
            choicePanel.Enabled = false;
            UninstallOutcome outcome;
            try
            {
                outcome = UninstallerEngine.Run(installDir, selection, deleteData);
            }
            catch (Exception ex)
            {
                outcome = new UninstallOutcome();
                outcome.AddError("卸载过程中发生异常：" + ex.Message);
            }
            ShowOutcome(outcome);
        }

        private void ShowOutcome(UninstallOutcome outcome)
        {
            StringBuilder sb = new StringBuilder();
            if (outcome.AppRemoved)
            {
                sb.AppendLine("Mira 程序文件、快捷方式和卸载登记已移除。");
            }
            else
            {
                sb.AppendLine("Mira 程序文件未能完全移除，请查看下方错误。");
            }
            sb.AppendLine();

            foreach (string line in outcome.Info)
            {
                sb.AppendLine("• " + line);
            }
            if (outcome.DeletedData.Count > 0)
            {
                sb.AppendLine();
                sb.AppendLine("已删除的本地数据：");
                foreach (string path in outcome.DeletedData) sb.AppendLine("  " + path);
            }
            if (outcome.SkippedData.Count > 0)
            {
                sb.AppendLine();
                sb.AppendLine("为了安全未删除的数据：");
                foreach (string line in outcome.SkippedData) sb.AppendLine("  " + line);
            }
            if (outcome.DeleteDataRequested && outcome.DeletedData.Count == 0 && outcome.SkippedData.Count == 0 && outcome.AppRemoved)
            {
                sb.AppendLine();
                sb.AppendLine("没有找到需要删除的本地数据目录。");
            }
            if (outcome.Errors.Count > 0)
            {
                sb.AppendLine();
                sb.AppendLine("错误：");
                foreach (string line in outcome.Errors) sb.AppendLine("  " + line);
            }

            resultTitle.Text = outcome.HasErrors ? "卸载完成，但有项目未处理" : "卸载完成";
            resultTitle.ForeColor = outcome.HasErrors ? Color.FromArgb(159, 58, 42) : Color.FromArgb(37, 34, 52);
            resultBox.Text = sb.ToString().Replace("\n", "\r\n").Replace("\r\r\n", "\r\n");
            choicePanel.Visible = false;
            resultPanel.Visible = true;
            resultPanel.BringToFront();
        }
    }

    internal static class Program
    {
        private static string DisplayVersion()
        {
            try
            {
                Version v = Assembly.GetExecutingAssembly().GetName().Version;
                if (v != null) return v.Major + "." + v.Minor + "." + v.Build;
            }
            catch { }
            return "";
        }

        private static void ScheduleSelfDelete()
        {
            try
            {
                string exe = Application.ExecutablePath;
                string dir = Path.GetDirectoryName(exe);
                string tempRoot = Path.GetFullPath(Path.GetTempPath()).TrimEnd('\\');
                if (!PathSafety.IsSameOrInside(exe, tempRoot)) return; // never delete a non-temp copy
                string args = "/c ping -n 2 127.0.0.1 >nul & del /f /q \"" + exe + "\" & rmdir /s /q \"" + dir + "\"";
                ProcessStartInfo psi = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"), args);
                psi.CreateNoWindow = true;
                psi.UseShellExecute = false;
                psi.WindowStyle = ProcessWindowStyle.Hidden;
                psi.WorkingDirectory = Path.GetTempPath();
                Process.Start(psi);
            }
            catch
            {
                // Leaving the temp copy behind is harmless; the result dialog already told the user.
            }
        }

        [STAThread]
        private static int Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            string workerFlag = Environment.GetEnvironmentVariable("MIRA_UNINSTALL_WORKER");
            bool isWorker = string.Equals(workerFlag, "1", StringComparison.Ordinal);
            if (isWorker)
            {
                string installDir = Environment.GetEnvironmentVariable("MIRA_UNINSTALL_INSTALL_DIR");
                if (string.IsNullOrEmpty(installDir) || !Directory.Exists(installDir))
                {
                    MessageBox.Show("未找到 Mira 安装目录，无法继续卸载。", "卸载 Mira", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    ScheduleSelfDelete();
                    return 1;
                }
                string version = DisplayVersion();
                try
                {
                    using (RegistryKey key = Registry.CurrentUser.OpenSubKey(UninstallerEngine.RegistrySubKey, false))
                    {
                        if (key != null)
                        {
                            object dv = key.GetValue("DisplayVersion");
                            if (dv != null && !string.IsNullOrEmpty(Convert.ToString(dv).Trim())) version = Convert.ToString(dv).Trim();
                        }
                    }
                }
                catch { }
                try
                {
                    Application.Run(new UninstallerForm(installDir, version));
                }
                finally
                {
                    ScheduleSelfDelete();
                }
                return 0;
            }

            string originalExe = Application.ExecutablePath;
            string installDirOriginal = Path.GetDirectoryName(originalExe);
            if (string.IsNullOrEmpty(installDirOriginal) || !File.Exists(Path.Combine(installDirOriginal, "Mira.exe")))
            {
                MessageBox.Show(
                    "未找到 Mira 安装目录。请从 Mira 安装文件夹中的 Uninstall Mira.exe 运行卸载程序。",
                    "卸载 Mira",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                return 1;
            }
            string tempDir = Path.Combine(Path.GetTempPath(), "Mira-Uninstall-" + Guid.NewGuid().ToString("N").Substring(0, 10));
            try
            {
                Directory.CreateDirectory(tempDir);
                string workerExe = Path.Combine(tempDir, "Uninstall Mira.exe");
                File.Copy(originalExe, workerExe, true);
                ProcessStartInfo psi = new ProcessStartInfo(workerExe);
                psi.UseShellExecute = false;
                psi.WorkingDirectory = tempDir;
                psi.EnvironmentVariables["MIRA_UNINSTALL_WORKER"] = "1";
                psi.EnvironmentVariables["MIRA_UNINSTALL_INSTALL_DIR"] = installDirOriginal;
                Process.Start(psi);
                return 0;
            }
            catch (Exception ex)
            {
                try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true); } catch { }
                MessageBox.Show("无法启动卸载程序：" + ex.Message, "卸载 Mira", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
        }
    }
}
