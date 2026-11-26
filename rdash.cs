// rdash.exe 런처 — 빌드: C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe /nologo /win32icon:rdash.ico /out:rdash.exe rdash.cs
using System;
using System.Diagnostics;
using System.Text;

static class Rdash {
  const string kNode = "node";
  const string kBundledNode = "node\\node.exe";
  const string kServer = "backend/server.js";
  const string kUrlMark = "http://localhost:";

  // npm run web 과 같은 서버를 띄우고, 서버가 찍는 로컬 주소를 브라우저로 연다
  static int Main() {
    var utf8 = new UTF8Encoding(false);
    Console.OutputEncoding = utf8;
    string dir = AppDomain.CurrentDomain.BaseDirectory;
    string node_path = kNode;
    string bundled = System.IO.Path.Combine(dir, kBundledNode);
    bool is_bundled = System.IO.File.Exists(bundled);
    if (is_bundled) {
      node_path = bundled;
    }
    var psi = new ProcessStartInfo(node_path, kServer);
    psi.WorkingDirectory = dir;
    psi.UseShellExecute = false;
    psi.RedirectStandardOutput = true;
    psi.StandardOutputEncoding = utf8;
    var node = Process.Start(psi);
    bool is_opened = false;
    string line;
    while ((line = node.StandardOutput.ReadLine()) != null) {
      Console.WriteLine(line);
      int at = line.IndexOf(kUrlMark);
      bool is_url_line = at >= 0;
      if (is_url_line && !is_opened) {
        Process.Start(line.Substring(at).Trim());
        is_opened = true;
      }
    }
    node.WaitForExit();
    bool is_failed = node.ExitCode != 0;
    if (is_failed) {
      Console.WriteLine("서버가 종료되었습니다. 아무 키나 누르면 닫힙니다.");
      Console.ReadKey();
    }
    return node.ExitCode;
  }
}
