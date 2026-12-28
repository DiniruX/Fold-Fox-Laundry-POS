# Sends a file to a Windows printer as a RAW job (bypasses the driver's
# rendering, so ESC/P commands reach the Epson LQ-310 untouched).
param(
  [Parameter(Mandatory = $true)][string]$PrinterName,
  [Parameter(Mandatory = $true)][string]$Path,
  [string]$JobName = 'Fold Fox receipt'
)
$ErrorActionPreference = 'Stop'

if (-not ('FoldFox.RawPrinter' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

namespace FoldFox {
  public static class RawPrinter {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public class DOCINFO {
      [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
      [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
      [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
    }

    [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool OpenPrinter(string name, out IntPtr handle, IntPtr defaults);
    [DllImport("winspool.drv", SetLastError = true)]
    static extern bool ClosePrinter(IntPtr handle);
    [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern int StartDocPrinter(IntPtr handle, int level, [In] DOCINFO doc);
    [DllImport("winspool.drv", SetLastError = true)]
    static extern bool EndDocPrinter(IntPtr handle);
    [DllImport("winspool.drv", SetLastError = true)]
    static extern bool StartPagePrinter(IntPtr handle);
    [DllImport("winspool.drv", SetLastError = true)]
    static extern bool EndPagePrinter(IntPtr handle);
    [DllImport("winspool.drv", SetLastError = true)]
    static extern bool WritePrinter(IntPtr handle, byte[] bytes, int count, out int written);

    public static void Send(string printer, byte[] bytes, string jobName) {
      IntPtr h;
      if (!OpenPrinter(printer, out h, IntPtr.Zero))
        throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot open printer '" + printer + "'");
      try {
        DOCINFO doc = new DOCINFO { pDocName = jobName, pDataType = "RAW" };
        if (StartDocPrinter(h, 1, doc) == 0)
          throw new Win32Exception(Marshal.GetLastWin32Error(), "StartDocPrinter failed");
        try {
          if (!StartPagePrinter(h))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "StartPagePrinter failed");
          int written;
          bool ok = WritePrinter(h, bytes, bytes.Length, out written);
          EndPagePrinter(h);
          if (!ok || written != bytes.Length)
            throw new Win32Exception(Marshal.GetLastWin32Error(), "WritePrinter failed");
        } finally {
          EndDocPrinter(h);
        }
      } finally {
        ClosePrinter(h);
      }
    }
  }
}
'@
}

$bytes = [System.IO.File]::ReadAllBytes($Path)
[FoldFox.RawPrinter]::Send($PrinterName, $bytes, $JobName)
