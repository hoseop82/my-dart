// '나만의 DART.exe'의 원본. 파이썬을 찾아 app\server.py 를 창 없이 켠다.
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using Microsoft.Win32;

static class Launcher {
    static string FindPython() {
        foreach (RegistryKey root in new[] { Registry.CurrentUser, Registry.LocalMachine })
            using (RegistryKey core = root.OpenSubKey(@"Software\Python\PythonCore")) {
                if (core == null) continue;
                foreach (string v in core.GetSubKeyNames().OrderByDescending(n => n.Length).ThenByDescending(n => n))
                    using (RegistryKey k = core.OpenSubKey(v + @"\InstallPath")) {
                        string dir = k == null ? null : k.GetValue("") as string;
                        if (dir != null && File.Exists(Path.Combine(dir, "pythonw.exe"))) return Path.Combine(dir, "pythonw.exe");
                    }
            }
        string home = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\Python");
        if (!Directory.Exists(home)) return null;
        return Directory.GetDirectories(home, "Python3*").OrderByDescending(d => d)
            .Select(d => Path.Combine(d, "pythonw.exe")).FirstOrDefault(File.Exists);
    }

    [STAThread]
    static void Main() {
        string here = AppDomain.CurrentDomain.BaseDirectory, script = Path.Combine(here, @"app\server.py"), py = FindPython();
        if (!File.Exists(script)) { Say("이 파일은 app 폴더와 같은 곳에 있어야 해요."); return; }
        if (py == null) { Say("파이썬을 찾지 못했어요. python.org 에서 파이썬을 설치한 뒤 다시 눌러 주세요."); return; }
        try {
            Process.Start(new ProcessStartInfo(py, "\"" + script + "\"") { WorkingDirectory = here, UseShellExecute = false, CreateNoWindow = true });
        } catch (Exception e) { Say("켜지 못했어요: " + e.Message); }
    }

    static void Say(string text) { MessageBox.Show(text, "호섭의 DART", MessageBoxButtons.OK, MessageBoxIcon.Information); }
}
