using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using LibreHardwareMonitor.Hardware;

// IGT Sensor Helper — reads CPU/GPU/RAM telemetry using LibreHardwareMonitorLib.
// Modes:
//   default  : streams 1 JSON line per second to stdout (child-process mode)
//   --pipe   : runs as a single-instance read-only Named Pipe server (\\.\pipe\IGT_Sensor_Pipe)
//              so non-admin In Game Tracker can read CPU temperatures without UAC prompts.

[DllImport("psapi.dll", SetLastError = true)]
static extern bool EmptyWorkingSet(IntPtr hProcess);

static void TrimMemory()
{
    GC.Collect(2, GCCollectionMode.Aggressive, true, true);
    GC.WaitForPendingFinalizers();
    try
    {
        using var proc = Process.GetCurrentProcess();
        EmptyWorkingSet(proc.Handle);
    }
    catch
    {
        // Best-effort working set trim
    }
}

var pipeMode = args.Any(a => a.Equals("--pipe", StringComparison.OrdinalIgnoreCase));

static string SampleJson(Computer computer)
{
    double? cpuUsage = null, cpuTemp = null, cpuClock = null, cpuPowerW = null;
    var cpuPerCore = new List<(int idx, int pct)>();
    double? gpuUsage = null, gpuTemp = null, gpuClock = null, vramUsedMb = null, gpuPowerW = null;
    double? ramUsedMb = null;

    foreach (var hw in computer.Hardware)
    {
        hw.Update();

        if (hw.HardwareType == HardwareType.Cpu)
        {
            var clocks = new List<double>();
            foreach (var s in hw.Sensors)
            {
                if (s.Value is null) continue;
                if (s.SensorType == SensorType.Load && s.Name == "CPU Total")
                    cpuUsage = s.Value;
                else if (s.SensorType == SensorType.Load && s.Name.StartsWith("CPU Core #", StringComparison.OrdinalIgnoreCase))
                {
                    var pct = (int)Math.Clamp(Math.Round(s.Value.Value), 0, 100);
                    cpuPerCore.Add((s.Index, pct));
                }
                else if (s.SensorType == SensorType.Temperature &&
                         (s.Name.Contains("Package", StringComparison.OrdinalIgnoreCase) ||
                          s.Name.Contains("Tctl", StringComparison.OrdinalIgnoreCase) ||
                          s.Name.Contains("Tdie", StringComparison.OrdinalIgnoreCase) ||
                          cpuTemp is null))
                    cpuTemp = s.Value;
                else if (s.SensorType == SensorType.Clock && s.Name.Contains("Core", StringComparison.OrdinalIgnoreCase))
                    clocks.Add(s.Value.Value);
                else if (s.SensorType == SensorType.Power &&
                         (s.Name.Contains("Package", StringComparison.OrdinalIgnoreCase) ||
                          s.Name.Contains("PPT", StringComparison.OrdinalIgnoreCase) ||
                          cpuPowerW is null))
                    cpuPowerW = s.Value;
            }
            if (clocks.Count > 0) cpuClock = clocks.Average();
        }
        else if (hw.HardwareType is HardwareType.GpuNvidia or HardwareType.GpuAmd or HardwareType.GpuIntel)
        {
            double? localLoad = null, localTemp = null, localClock = null, localVram = null, localPower = null;
            foreach (var s in hw.Sensors)
            {
                if (s.Value is null) continue;
                if (s.SensorType == SensorType.Load &&
                    (s.Name.Contains("Core", StringComparison.OrdinalIgnoreCase) ||
                     (localLoad is null && s.Name.Equals("D3D 3D", StringComparison.OrdinalIgnoreCase))))
                    localLoad = s.Value;
                else if (s.SensorType == SensorType.Temperature &&
                         (s.Name.Contains("Core", StringComparison.OrdinalIgnoreCase) ||
                          (localTemp is null && !s.Name.Contains("Hot Spot", StringComparison.OrdinalIgnoreCase)) ||
                          localTemp is null))
                    localTemp = s.Value;
                else if (s.SensorType == SensorType.Clock && s.Name.Contains("Core", StringComparison.OrdinalIgnoreCase))
                    localClock = s.Value;
                else if (s.SensorType == SensorType.SmallData &&
                         (s.Name.Contains("GPU Memory Used", StringComparison.OrdinalIgnoreCase) ||
                          s.Name.Contains("D3D Dedicated Memory Used", StringComparison.OrdinalIgnoreCase) ||
                          s.Name.Contains("Memory Used", StringComparison.OrdinalIgnoreCase)))
                    localVram = s.Value;
                else if (s.SensorType == SensorType.Power &&
                         (s.Name.Contains("Package", StringComparison.OrdinalIgnoreCase) ||
                          s.Name.Contains("GPU Power", StringComparison.OrdinalIgnoreCase) ||
                          s.Name.Contains("Total", StringComparison.OrdinalIgnoreCase) ||
                          s.Name.Contains("Core", StringComparison.OrdinalIgnoreCase) ||
                          localPower is null))
                    localPower = s.Value;
            }
            if (gpuUsage is null || (localLoad ?? 0) > gpuUsage)
            {
                gpuUsage = localLoad ?? gpuUsage;
                gpuTemp = localTemp ?? gpuTemp;
                gpuClock = localClock ?? gpuClock;
                vramUsedMb = localVram ?? vramUsedMb;
                gpuPowerW = localPower ?? gpuPowerW;
            }
        }
        else if (hw.HardwareType == HardwareType.Memory)
        {
            foreach (var s in hw.Sensors)
            {
                if (s.Value is null) continue;
                if (s.SensorType == SensorType.Data && s.Name == "Memory Used")
                    ramUsedMb = s.Value.Value * 1024.0;
            }
        }
    }

    var payload = new SensorPayload(
        cpuUsage,
        cpuTemp,
        cpuClock,
        cpuPowerW,
        cpuPerCore.OrderBy(x => x.idx).Select(x => x.pct).ToArray(),
        gpuUsage,
        gpuTemp,
        gpuClock,
        gpuPowerW,
        vramUsedMb,
        ramUsedMb);

    return JsonSerializer.Serialize(payload, SensorJsonContext.Default.SensorPayload);
}

var computer = new Computer
{
    IsCpuEnabled = true,
    IsGpuEnabled = true,
    IsMemoryEnabled = true
};

computer.Open();
TrimMemory();
AppDomain.CurrentDomain.ProcessExit += (_, _) => computer.Close();
Console.CancelKeyPress += (_, _) => computer.Close();

if (pipeMode)
{
    using var singleInstance = new Mutex(true, @"Global\IGT_Sensor_Helper_Mutex", out bool createdNew);
    if (!createdNew)
    {
        computer.Close();
        return;
    }

    // Read-only pipe security: Authenticated Users get GENERIC_READ (PipeAccessRights.Read) — zero write/control surface
    var pipeSecurity = new PipeSecurity();
    pipeSecurity.AddAccessRule(new PipeAccessRule(
        new SecurityIdentifier(WellKnownSidType.AuthenticatedUserSid, null),
        PipeAccessRights.Read,
        AccessControlType.Allow));
    pipeSecurity.AddAccessRule(new PipeAccessRule(
        new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null),
        PipeAccessRights.FullControl,
        AccessControlType.Allow));
    pipeSecurity.AddAccessRule(new PipeAccessRule(
        new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
        PipeAccessRights.FullControl,
        AccessControlType.Allow));

    const int maxPipeInstances = 4;
    var utf8NoBom = new UTF8Encoding(false);
    var clientLock = new object();
    var activeClients = 0;
    var hasClients = new ManualResetEventSlim(false);
    var sampleReady = new ManualResetEventSlim(false);
    string? latestJson = null;

    // Single-threaded LibreHardwareMonitor sampler (0% CPU while no clients are connected)
    var samplerThread = new Thread(() =>
    {
        var tick = 0;
        while (true)
        {
            hasClients.Wait();
            try
            {
                var json = SampleJson(computer);
                Volatile.Write(ref latestJson, json);
                sampleReady.Set();
                if (++tick % 60 == 0) TrimMemory();
            }
            catch
            {
                // Ignore transient sensor poll failures
            }
            Thread.Sleep(1000);
        }
    })
    {
        IsBackground = true,
        Name = "igt-sensor-sampler",
    };
    samplerThread.Start();

    // Run up to `maxPipeInstances` concurrent read-only pipe listeners so a single rogue local
    // process holding one pipe handle cannot starve In Game Tracker.
    void ServePipeSlot()
    {
        while (true)
        {
            var counted = false;
            try
            {
                using var server = NamedPipeServerStreamAcl.Create(
                    "IGT_Sensor_Pipe",
                    PipeDirection.Out,
                    maxPipeInstances,
                    PipeTransmissionMode.Byte,
                    PipeOptions.None,
                    0,
                    4096,
                    pipeSecurity);

                server.WaitForConnection();

                lock (clientLock)
                {
                    if (++activeClients == 1)
                    {
                        hasClients.Set();
                    }
                    counted = true;
                }

                // Wait briefly for the first fresh sample after waking from idle
                sampleReady.Wait(1500);

                using var writer = new StreamWriter(server, utf8NoBom) { AutoFlush = true };
                while (server.IsConnected)
                {
                    var snapshot = Volatile.Read(ref latestJson);
                    if (snapshot is not null)
                    {
                        writer.WriteLine(snapshot);
                    }
                    Thread.Sleep(1000);
                }
            }
            catch (IOException)
            {
                // Client disconnected
            }
            catch (ObjectDisposedException)
            {
                // Pipe disposed
            }
            catch
            {
                Thread.Sleep(1000);
            }
            finally
            {
                var becameIdle = false;
                if (counted)
                {
                    lock (clientLock)
                    {
                        if (--activeClients == 0)
                        {
                            hasClients.Reset();
                            sampleReady.Reset();
                            becameIdle = true;
                        }
                    }
                }
                if (becameIdle)
                {
                    TrimMemory();
                }
            }
        }
    }

    for (var i = 0; i < maxPipeInstances - 1; i++)
    {
        new Thread(ServePipeSlot)
        {
            IsBackground = true,
            Name = $"igt-pipe-slot-{i + 1}",
        }.Start();
    }
    ServePipeSlot();
}
else
{
    var tick = 0;
    while (true)
    {
        Console.WriteLine(SampleJson(computer));
        Console.Out.Flush();
        if (++tick % 60 == 0) TrimMemory();
        Thread.Sleep(1000);
    }
}

sealed record SensorPayload(
    double? CpuUsage,
    double? CpuTemp,
    double? CpuClockMhz,
    double? CpuPowerW,
    int[] CpuPerCoreUsage,
    double? GpuUsage,
    double? GpuTemp,
    double? GpuClockMhz,
    double? GpuPowerW,
    double? VramUsedMb,
    double? RamUsedMb);

[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase)]
[JsonSerializable(typeof(SensorPayload))]
partial class SensorJsonContext : JsonSerializerContext { }
