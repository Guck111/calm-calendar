// What the crash tests need beside a driver session, which ends with the page it was opened on: the pages over the
// remote debugging port, the processes of WebView2 and the windows as Windows sees them
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fetchTargets, startOrStop, waitFor } from "./start.mjs";

const COMMAND_TIMEOUT = 10_000;

/** One command to a page; a page that dies of it gives no answer */
const command = (target, method, params = {}) =>
  new Promise((done, fail) => {
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    const end = (finish, value) => {
      clearTimeout(timer);
      socket.close();
      finish(value);
    };
    const timer = setTimeout(() => end(fail, new Error(`${method}: no answer`)), COMMAND_TIMEOUT);
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method, params }));
    socket.onerror = () => end(fail, new Error(`${method}: no connection`));
    socket.onclose = () => end(fail, new Error(`${method}: the page is gone`));
    socket.onmessage = ({ data }) => {
      const { id, result, error } = JSON.parse(data);
      if (error) end(fail, new Error(`${method}: ${error.message}`));
      else if (id === 1) end(done, result);
    };
  });

const pageOf = (target) => {
  const evaluate = async (expression) => (await command(target, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
  const waits = (expression) => evaluate(expression).catch(() => false);
  return { target, evaluate, waitFor: (expression) => waitFor(() => waits(expression), `never came: ${expression}`) };
};

const kindOf = ({ url }) => new URL(url).searchParams.get("window") ?? "main";

/** The pages of the app by their windows ("main", "widget"…) */
export const openPages = async (port) => {
  const targets = await fetchTargets(port).catch(() => []);
  return Object.fromEntries(targets.filter((t) => t.type === "page" && t.url.startsWith("http")).map((t) => [kindOf(t), pageOf(t)]));
};

/** Every one of the windows has a page that has drawn itself; without: the mark left on the page before it died */
export const waitForPages = async (port, kinds, without) => {
  const drawn = `document.querySelector("#root")?.childElementCount > 0${without ? ` && window.${without} === undefined` : ""}`;
  let pages = {};
  const all = async () => {
    pages = await openPages(port);
    const answers = await Promise.all(kinds.map((kind) => pages[kind]?.evaluate(drawn).catch(() => false)));
    return answers.every(Boolean);
  };
  await waitFor(all, () => `not every page is there: ${Object.keys(pages).join(", ")} of ${kinds.join(", ")}`);
  return pages;
};

export const crashPage = (page) => command(page.target, "Page.crash").then(
  () => {},
  () => {},
);

const powershell = async (script) => {
  const { stdout } = await promisify(execFile)("powershell", ["-NoProfile", "-NonInteractive", "-Command", script]);
  return stdout.trim();
};

/** The browser process of WebView2: a child of the app without a type of its own */
export const engineProcess = async (app) =>
  Number(await powershell(`(Get-CimInstance Win32_Process -Filter "ParentProcessId=${app} AND Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -notmatch '--type=' } | Select-Object -First 1).ProcessId`));

const LIST_WINDOWS = `
Add-Type @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class Windows {
  delegate bool Each(IntPtr h, IntPtr p);
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr p);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int what);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int how);
  public static bool Show(long h, int how) { return ShowWindow(new IntPtr(h), how); }
  public static bool Close(long h) { return PostMessage(new IntPtr(h), 0x10, IntPtr.Zero, IntPtr.Zero); }
  public static List<object> Shown(uint app) {
    var found = new List<object>();
    EnumWindows((h, p) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid != app || !IsWindowVisible(h)) return true;
      Rect r; GetWindowRect(h, out r);
      if (r.Right == r.Left) return true;
      var kind = new StringBuilder(99); GetClassName(h, kind, 99);
      var title = new StringBuilder(99); GetWindowText(h, title, 99);
      found.Add(new { handle = h.ToInt64(), kind = kind.ToString(), title = title.ToString(), minimized = IsIconic(h), maximized = IsZoomed(h), onTop = (GetWindowLong(h, -20) & 8) != 0, left = r.Left, top = r.Top, right = r.Right, bottom = r.Bottom });
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
'@
`;

/** The windows of the app on the screen, the highest first */
const listWindows = async (app) => JSON.parse((await powershell(`${LIST_WINDOWS} ConvertTo-Json -Compress @([Windows]::Shown(${app}))`)) || "[]");

export const shownWindows = async (app) => (await listWindows(app)).map(({ handle: _, ...window }) => window);

/** The widest one, and the only one that can be minimized */
const mainOf = (windows) => windows.find((w) => w.minimized) ?? windows.toSorted((a, b) => b.right - b.left - (a.right - a.left))[0];

export const mainWindow = async (app) => mainOf(await shownWindows(app));

const onMainWindow = async (app, act) => {
  const { handle } = mainOf(await listWindows(app));
  await powershell(`${LIST_WINDOWS} ${act(handle)}`);
};

/** The cross of the main window: it hides to the tray */
export const closeMainWindow = (app) => onMainWindow(app, (handle) => `[Windows]::Close(${handle})`);

const HOW = { maximize: 3, minimize: 6, restore: 9 };

/** As by its buttons and the taskbar: "maximize", "minimize" or "restore" */
export const showMainWindow = (app, how) => onMainWindow(app, (handle) => `[Windows]::Show(${handle}, ${HOW[how]})`);

/** An ordinary window of another program, in front of all the others; the answer closes it */
export const openOtherProgram = async () => {
  const script = "Add-Type -AssemblyName System.Windows.Forms; $f = New-Object Windows.Forms.Form; $f.Add_Shown({ $f.Activate(); [Console]::WriteLine('shown') }); [void]$f.ShowDialog()";
  const program = spawn("powershell", ["-NoProfile", "-Command", script], { stdio: ["ignore", "pipe", "inherit"] });
  let said = "";
  program.stdout.on("data", (text) => (said += text));
  const close = async () => program.kill();
  await startOrStop(() => waitFor(() => said.includes("shown"), "the window of the other program did not open"), close);
  return close;
};
