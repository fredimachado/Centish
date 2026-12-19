// Small Windows front end for the pinned Soundor host. It uses the same
// SVH1 framing and "host" presentation as @soundor/vst3-host (protocol v1).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

static class Centish
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

    static void Send(BinaryWriter pipe, int id, string method, object args)
    {
        var data = Encoding.UTF8.GetBytes(Json.Serialize(new { id, method, @params = args }));
        pipe.Write(Encoding.ASCII.GetBytes("SVH1"));
        pipe.Write(data.Length);
        pipe.Write(0); // control messages have no binary payload
        pipe.Write(data);
        pipe.Flush();
    }

    static Dictionary<string,object> Read(BinaryReader pipe)
    {
        if (Encoding.ASCII.GetString(pipe.ReadBytes(4)) != "SVH1")
            throw new IOException("The Soundor host stopped or returned an invalid message.");
        int n = pipe.ReadInt32(), payload = pipe.ReadInt32();
        if (n < 0 || n > 1048576 || payload != 0)
            throw new IOException("Unexpected Soundor control frame.");
        var frame = Json.Deserialize<Dictionary<string,object>>(Encoding.UTF8.GetString(pipe.ReadBytes(n)));
        if (frame.ContainsKey("error"))
            throw new IOException((string)((Dictionary<string,object>)frame["error"])["message"]);
        return frame;
    }

    static void Run(string file, bool check)
    {
        string root = AppDomain.CurrentDomain.BaseDirectory;
        var settings = new ProcessStartInfo(Path.Combine(root, "host", "soundor-vst3-host.exe"), "--ui") {
            WorkingDirectory = root, CreateNoWindow = true, UseShellExecute = false,
            RedirectStandardInput = true, RedirectStandardOutput = true
        };
        // Match Live's editor renderer. Keep the setting local to the host.
        if (String.IsNullOrEmpty(settings.EnvironmentVariables["SOUNDOR_RENDERER"]))
            settings.EnvironmentVariables["SOUNDOR_RENDERER"] = "cpu";
        using (var host = Process.Start(settings))
        using (var output = new BinaryReader(host.StandardOutput.BaseStream))
        using (var input = new BinaryWriter(host.StandardInput.BaseStream))
        {
            var hello = Read(output);
            if ((string)hello["event"] != "hello" ||
                (int)((Dictionary<string,object>)hello["params"])["protocol"] != 1)
                throw new IOException("Incompatible Soundor host.");
            Send(input, 1, "load", new {
                path = Path.Combine(root, "Centish.vst3"), sampleRate = 48000, blockSize = 128,
                openEditor = true, presentation = "host"
            });

            // No audio device is opened until the player presses Play.
            while (true)
            {
                var packet = Read(output);
                object evt;
                if (packet.TryGetValue("event", out evt)) {
                    if ((string)evt == "editorClosed") break;
                    continue;
                }
                int id = (int)packet["id"];
                if (id == 1) {
                    Send(input, 2, "setAudio", new {
                        input = file == null ? "microphone" : "file",
                        file, muted = false, volume = 0.55
                    });
                }
                if (id == 2 && check) {
                    var state = (Dictionary<string,object>)packet["result"];
                    if ((bool)state["running"] || (string)state["input"] != (file == null ? "microphone" : "file"))
                        throw new IOException("Unexpected initial audio settings.");
                    break;
                }
            }
            Send(input, 3, "shutdown", new {});
            if (!host.WaitForExit(6000)) {
                host.Kill();
                throw new IOException("The host did not close in time.");
            }
            if (host.ExitCode != 0) throw new IOException("Host exit code " + host.ExitCode);
        }
    }

    [STAThread]
    static int Main(string[] args)
    {
        bool check = args.Length > 0 && args[0] == "--check";
        try {
            int index = check ? 1 : 0;
            Run(args.Length > index ? Path.GetFullPath(args[index]) : null, check);
            return 0;
        } catch (Exception ex) {
            if (check) Console.Error.WriteLine(ex.ToString());
            else MessageBox.Show(ex.Message, "Centish", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
