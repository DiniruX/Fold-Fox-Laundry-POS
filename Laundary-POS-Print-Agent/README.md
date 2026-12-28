# Fold Fox Print Agent

Lets the Fold Fox POS (running in Chrome from Vercel) print receipts on the
**Epson LQ-310** connected to the counter PC, in one click with no print dialog.

The POS lays out the receipt as plain text and turns it into ESC/P printer
commands. The agent passes those bytes to the Windows print queue as a **RAW**
job. The printer then uses its own fonts, which is fast, sharp, and strikes
hard enough to mark all 3 plies.

```
POS (Chrome)  --HTTP-->  Print Agent (127.0.0.1:9311)  --RAW-->  Windows spooler  -->  LQ-310 (USB)
```

## Install on the shop PC (Windows)

1. Install the **Epson LQ-310 driver**, connect the printer by USB and print a
   Windows test page once.
2. Install **Node.js LTS** from https://nodejs.org.
3. Copy this folder to `C:\FoldFoxPrintAgent`.
4. Double-click **`install.bat`**. It:
   - adds a hidden auto-start entry to the user's Startup folder (no admin needed),
   - starts the agent and lists the printers it can see.
5. In the POS open **Settings → Printer**. If Chrome asks to access local
   devices, click **Allow**. Select the LQ-310, then **Save**.
6. On the printer, turn **Auto tear off OFF** in Default Settings mode (see the
   LQ-310 user guide). The POS handles the tear position itself.
7. Load the 3-ply paper with a perforation **at the tear bar** and click
   **Alignment page**. Adjust the **tear-bar gap** (the distance from the print
   head to the tear bar, 1.5" by default) until the last line prints just above
   the perforation. Each receipt then starts at the print head, keeps its
   thank-you footer at the bottom of the half sheet, and ends with the next
   perforation at the tear bar: tear it off and the next one is ready.

To remove the agent, run **`uninstall.bat`**.

## Configuration

`config.json` is created on first run:

| Key | Default | Meaning |
|---|---|---|
| `port` | `9311` | Local port. If you change it, also change "Agent address" in the POS. |
| `defaultPrinter` | `""` | Printer used when the POS doesn't name one. Empty means the Windows default. |
| `allowedOrigins` | production and local dev URLs | Web addresses allowed to print. **Add a new domain here** if the POS moves. |

Restart the agent after editing it: run `install.bat` again, or sign out and
back in to Windows.

## API

| Method | Path | Body / result |
|---|---|---|
| GET | `/health` | `{ ok, version, platform }` |
| GET | `/printers` | `{ printers: [{ name, isDefault }] }` |
| POST | `/print` | `{ data: <base64 bytes>, printer?, copies? (1-5), jobName? }` |

## Security

- Listens on `127.0.0.1` only, so other computers can't reach it.
- Browser requests are accepted only from `allowedOrigins`. `/print` requires
  JSON, which forces a CORS preflight, so other websites can't trigger prints.
- Jobs run one at a time and are logged to `agent.log`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| POS shows "Print Agent is not reachable" | Run `install.bat` again and check `agent.log`. In Chrome site settings, make sure "Local network access" is allowed for the POS site. |
| "Cannot open printer" | The printer name changed. Pick it again in Settings → Printer. |
| Prints drift down the page | Make sure Auto tear off is OFF, reload the paper with a perforation at the tear bar, then fine-tune the tear-bar gap with the alignment page. |
| Faint third copy | Use **Draft** quality and set the paper-thickness lever to the 3-ply position. |
| Works on macOS/Linux for testing | The agent falls back to CUPS (`lp -o raw`). |
