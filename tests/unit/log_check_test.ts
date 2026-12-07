// The rule-based log check (uhm-ai-assistant/log_check.ts) on log lines in the shapes Assetto
// Corsa, Content Manager and CSP write them: which rule fires, what is named, what is masked.
import { assert, assertEquals } from "../support/assert.ts";
import { analyzeLog, contentOf, gpuOf, mask, reportText } from "../../supabase/functions/uhm-ai-assistant/log_check.ts";
import { LOG_NAME } from "../../supabase/functions/_shared/log_file.ts";

const filler = (n: number) => Array.from({ length: n }, (_, i) => `[${i}] ksEditor: loading something fine`).join("\n");
const ids = (text: string) => analyzeLog(text).findings.map((f) => f.id);

Deno.test("log names: log.txt and friends, not other files", () => {
  for (
    const n of [
      "log.txt",
      "Log.txt",
      "log (1).txt",
      "log - Copy.txt",
      "errors.txt",
      "custom_shaders_patch.log",
      "acs_log.txt",
    ]
  ) {
    assert(LOG_NAME.test(n), n);
  }
  for (const n of ["result.json", "blog.txt", "log.zip", "catalog.txt", "mylog.txt", "log.txt.exe"]) {
    assert(!LOG_NAME.test(n), n);
  }
});

Deno.test("a broken car mod is named; the crash it caused is not repeated", () => {
  const log = `${filler(50)}
LOADING CAR: content\\cars\\bmw_m4_street_mod\\
ERROR: Cannot load kn5: content\\cars\\bmw_m4_street_mod\\bmw_m4.kn5 not found
COULD NOT FIND SUSPENSION OBJECT SUSP_LF
CRASH in:
acs.exe: ksPhysics::loadCar`;
  const r = analyzeLog(log);
  assertEquals(r.findings.map((f) => f.id), ["mod"]);
  assert(r.findings[0].title.includes("ماشین «bmw_m4_street_mod»"), r.findings[0].title);
  assertEquals(contentOf("content/tracks/shuto_revival_project_beta/data"), {
    kind: "track",
    name: "shuto_revival_project_beta",
  });
});

Deno.test("CSP / Pure mismatch, ReShade dlls, memory, GPU driver, Python apps, AI line, Steam", () => {
  assertEquals(ids("[CSP] Weather script: error: attempt to index nil value (Pure)"), ["weather"]);
  assertEquals(ids("Failed to load dwrite.dll from C:\\Games\\AC\\dwrite.dll"), ["dll"]);
  assertEquals(ids("ReShade loaded: dxgi.dll"), ["dll"]);
  assertEquals(ids("ERROR: Out of memory while creating texture 4096x4096"), ["oom"]);
  assertEquals(ids("DirectX error: DXGI_ERROR_DEVICE_REMOVED (887A0005)"), ["gpu"]);
  const py = analyzeLog(`Traceback (most recent call last):
  File "apps/python/helicorsa/helicorsa.py", line 12, in acMain
NameError: name 'x' is not defined`);
  assertEquals(py.findings.map((f) => f.id), ["python"]);
  assert(py.findings[0].advice.includes("«helicorsa»"));
  const ai = analyzeLog("ERROR: content/tracks/my_drift_track/ai/fast_lane.ai not found");
  assertEquals(ai.findings.map((f) => f.id), ["ai_line"]);
  assert(ai.findings[0].title.includes("پیست «my_drift_track»"));
  assertEquals(ids("SteamAPI_Init failed"), ["steam"]);
  assertEquals(ids(`${filler(20)}\nCRASH in: acs.exe\nACCESS_VIOLATION`), ["crash"]);
  assertEquals(ids(filler(500)), []);
});

Deno.test("the crash at the end of a long log is found (tail kept), errors early on too", () => {
  const log = `ERROR: Out of memory\n${filler(5000)}\nCRASH in: acs.exe\ncontent\\cars\\ks_audi_r8\\data.acd`;
  assertEquals(ids(log), ["oom"]);
});

Deno.test("masking: the Windows user folder, Steam ids and long hashes never appear", () => {
  assertEquals(
    mask(
      "C:\\Users\\Ali Rezaei\\Documents\\Assetto Corsa\\logs  steam 76561198012345678 id 0123456789abcdef0123456789",
    ),
    "C:\\Users\\…\\Documents\\Assetto Corsa\\logs steam 7656119… id …",
  );
  const r = analyzeLog("ERROR: Out of memory in C:\\Users\\Ali\\AppData\\Local\\AcTools");
  assert(!r.findings[0].line.includes("Ali"));
});

Deno.test("report: numbered findings with the quoted line; the GPU; nothing found → admins will look", () => {
  const r = analyzeLog("Video card: NVIDIA GeForce GTX 1660 Ti, 6 GB\nERROR: Out of memory <tex>");
  assertEquals(gpuOf(["Video card: NVIDIA GeForce GTX 1660 Ti, 6 GB"]), "NVIDIA GeForce GTX 1660 Ti");
  const t = reportText("log.txt", 1_300_000, r);
  assert(t.includes("🔎 <b>بررسی لاگ</b> · <code>log.txt</code> · ۱٫۲ مگ"), t.split("\n")[0]);
  assert(t.includes("🖥 کارت گرافیک: NVIDIA GeForce GTX 1660 Ti"));
  assert(t.includes("① 🧠 <b>"));
  assert(t.includes("<blockquote>ERROR: Out of memory &lt;tex&gt;</blockquote>"));
  const none = reportText("log.txt", 900, analyzeLog(filler(10)));
  assert(none.includes("خطای شناخته‌شده‌ای پیدا نکردم") && none.includes("ادمین‌ها بررسی می‌کنن"));
  assert(none.includes("۱ کیلوبایت"));
});
