import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const BACKEND_DIR = app.isPackaged
  ? path.join(process.resourcesPath, "backend")
  : path.join(ROOT_DIR, "backend");
const USER_VENV_DIR = path.join(app.getPath("userData"), "backend-venv");

let mainWindow = null;
let backendProc = null;
let backendInfo = {
  baseUrl: "",
  wsUrl: "",
  token: "",
  ready: false,
  error: "",
};

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 18742;
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

function runCommand(cmd, args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d.toString();
    });
    child.stderr.on("data", (d) => {
      out += d.toString();
    });
    child.on("close", (code) => resolve({ ok: code === 0, code, out }));
    child.on("error", (err) => resolve({ ok: false, code: -1, out: String(err) }));
  });
}

function getSystemPython() {
  return process.platform === "win32" ? "python" : "python3";
}

function getVenvPython(venvDir) {
  return process.platform === "win32"
    ? path.join(venvDir, "Scripts", "python.exe")
    : path.join(venvDir, "bin", "python");
}

function resolveBackendPython() {
  const candidates = [
    path.join(BACKEND_DIR, ".venv", "bin", "python"),
    path.join(BACKEND_DIR, ".venv", "Scripts", "python.exe"),
    path.join(ROOT_DIR, ".venv", "bin", "python"),
    path.join(ROOT_DIR, ".venv", "Scripts", "python.exe"),
    getVenvPython(USER_VENV_DIR),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return getSystemPython();
}

async function ensurePackagedBackendEnv() {
  if (!app.isPackaged) return resolveBackendPython();

  const existing = resolveBackendPython();
  const check = await runCommand(existing, ["-c", "import fastapi, uvicorn, websockets, pydantic"], BACKEND_DIR);
  if (check.ok) return existing;

  // Fallback: create a writable venv inside userData and install requirements.txt
  const sysPy = getSystemPython();
  const venvPy = getVenvPython(USER_VENV_DIR);
  if (!fs.existsSync(venvPy)) {
    fs.mkdirSync(path.dirname(USER_VENV_DIR), { recursive: true });
    const mk = await runCommand(sysPy, ["-m", "venv", USER_VENV_DIR], BACKEND_DIR);
    if (!mk.ok) {
      backendInfo.error = `Не удалось создать Python venv (${sysPy}): ${mk.out.slice(-400)}`;
      return existing;
    }
  }
  const reqFile = path.join(BACKEND_DIR, "requirements.txt");
  if (fs.existsSync(reqFile)) {
    const pip = await runCommand(venvPy, ["-m", "pip", "install", "-q", "-r", reqFile], BACKEND_DIR);
    if (!pip.ok) {
      backendInfo.error = `Не удалось установить Python-зависимости: ${pip.out.slice(-400)}`;
      return existing;
    }
  }
  return venvPy;
}

async function waitForHealth(baseUrl, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return true;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function startBackend() {
  const port = await findFreePort();
  const token = crypto.randomBytes(20).toString("hex");
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws?token=${token}`;
  const py = await ensurePackagedBackendEnv();
  if (backendInfo.error) {
    backendInfo.ready = false;
    return;
  }

  backendInfo = { baseUrl, wsUrl, token, ready: false, error: "" };

  backendProc = spawn(
    py,
    ["-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", String(port), "--log-level", "warning"],
    {
      cwd: BACKEND_DIR,
      env: { ...process.env, FLASHDECK_TOKEN: token, PYTHONUNBUFFERED: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  let stderrBuf = "";
  backendProc.stdout.on("data", (chunk) => {
    process.stdout.write(`[backend] ${chunk}`);
  });
  backendProc.stderr.on("data", (chunk) => {
    const str = chunk.toString();
    stderrBuf += str;
    if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-4000);
    process.stderr.write(`[backend] ${str}`);
  });
  backendProc.on("exit", (code) => {
    if (!backendInfo.ready) {
      backendInfo.error = `Backend exited with code ${code}. ${stderrBuf}`.trim();
    }
    backendProc = null;
  });

  const ok = await waitForHealth(baseUrl, 15000);
  backendInfo.ready = ok;
  if (!ok && !backendInfo.error) {
    backendInfo.error = `Не удалось дождаться запуска Python-бэкенда (${py}). Проверь зависимости в backend/requirements.txt.`;
  }
}

function stopBackend() {
  if (!backendProc) return;
  const pid = backendProc.pid;
  try {
    if (process.platform === "win32" && pid) {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      backendProc.kill("SIGTERM");
    }
  } catch {
    // ignore
  }
  backendProc = null;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 1060,
    minHeight: 680,
    backgroundColor: "#0c0c0e",
    title: "FlashDeck",
    frame: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.mjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.on("maximize", () => {
    mainWindow?.webContents.send("flashdeck:window-state", { maximized: true });
  });
  mainWindow.on("unmaximize", () => {
    mainWindow?.webContents.send("flashdeck:window-state", { maximized: false });
  });

  const devUrl = process.env.FLASHDECK_DEV_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(ROOT_DIR, "dist", "index.html"));
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

// IPC
ipcMain.handle("flashdeck:get-backend-info", async () => backendInfo);

ipcMain.handle("flashdeck:pick-file", async (_evt, opts = {}) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: opts.title || "Выбрать файл",
    properties: ["openFile"],
    filters: opts.filters || [
      { name: "Images & Archives", extensions: ["img", "bin", "zip", "txt", "xml", "mbn", "elf"] },
      { name: "All files", extensions: ["*"] },
    ],
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

ipcMain.handle("flashdeck:pick-directory", async (_evt, opts = {}) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: opts.title || "Выбрать папку",
    properties: ["openDirectory", "createDirectory"],
  });
  if (result.canceled || !result.filePaths.length) return null;
  return result.filePaths[0];
});

ipcMain.handle("flashdeck:save-log", async (_evt, content) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: "Сохранить лог FlashDeck",
    defaultPath: `flashdeck-${new Date().toISOString().replace(/[:.]/g, "-")}.log`,
    filters: [{ name: "Log files", extensions: ["log", "txt"] }],
  });
  if (result.canceled || !result.filePath) return null;
  fs.writeFileSync(result.filePath, String(content ?? ""), "utf-8");
  return result.filePath;
});

ipcMain.handle("flashdeck:save-file", async (_evt, opts = {}) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: opts.title || "Сохранить файл",
    defaultPath: opts.defaultPath || "export.txt",
    filters: opts.filters || [{ name: "All files", extensions: ["*"] }],
  });
  if (result.canceled || !result.filePath) return null;
  fs.writeFileSync(result.filePath, String(opts.content ?? ""), "utf-8");
  return result.filePath;
});

ipcMain.handle("flashdeck:open-path", async (_evt, targetPath) => {
  if (!targetPath) return false;
  const p = String(targetPath);
  try {
    if (!fs.existsSync(p) && !path.extname(p)) {
      fs.mkdirSync(p, { recursive: true });
    }
    const err = await shell.openPath(p);
    return !err;
  } catch {
    return false;
  }
});

ipcMain.handle("flashdeck:open-external", async (_evt, url) => {
  if (!url) return false;
  const s = String(url);
  if (!s.startsWith("https://") && !s.startsWith("http://")) return false;
  await shell.openExternal(s);
  return true;
});

ipcMain.handle("flashdeck:window-control", (_evt, action) => {
  if (!mainWindow) return false;
  if (action === "minimize") mainWindow.minimize();
  else if (action === "maximize") {
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  } else if (action === "close") mainWindow.close();
  return mainWindow.isMaximized();
});

ipcMain.handle("flashdeck:window-is-maximized", () => {
  return mainWindow ? mainWindow.isMaximized() : false;
});

app.whenReady().then(async () => {
  await startBackend();
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("before-quit", () => {
  stopBackend();
});

app.on("window-all-closed", () => {
  stopBackend();
  if (process.platform !== "darwin") app.quit();
});
