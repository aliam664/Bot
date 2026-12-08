// The rule-based log check (uhm-ai-assistant/log_check.ts) on log lines in the shapes Assetto
// Corsa, Content Manager and CSP write them: which rule fires, what is named, what is masked.
import { assert, assertEquals } from "../support/assert.ts";
import {
  analyzeLog,
  analyzeReport,
  contentOf,
  cspOf,
  gpuOf,
  iniValue,
  mask,
  reportText,
  wantEntry,
} from "../../supabase/functions/uhm-ai-assistant/log_check.ts";
import { isLogFile, LOG_NAME, REPORT_NAME } from "../../supabase/functions/_shared/log_file.ts";
import { inflateRaw, isZip, unzip } from "../../supabase/functions/uhm-ai-assistant/zip.ts";
import { makeZip } from "../support/zip.ts";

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
  // Custom Shaders Patch crash reports
  for (const n of ["crash_20261208_182628.report", "crash_20261208_182628 (1).report", "Crash_x.report"]) {
    assert(REPORT_NAME.test(n), n);
    assert(isLogFile({ document: { file_name: n } }), n);
  }
  for (
    const n of [
      "crash_1.report.exe",
      "report.report",
      "mycrash_1.report",
      "crash_1.zip",
      "crashes.report",
      "crashes.txt",
    ]
  ) {
    assert(!REPORT_NAME.test(n), n);
  }
  assert(!isLogFile({ text: "crash_1.report" }));
});

// ─── crash reports (ZIP) ────────────────────────────────────────────────────────────────
const RACE_INI = `[HEADER]
VERSION=2
[RACE]
TRACK=shuto_revival_project_beta
CONFIG_TRACK=heiwajima_pa_n
MODEL=ks_toyota_supra_mkiv ; the player's car
DRIVER_NAME=Ali Rezaei
[CAR_0]
MODEL=other_car
`;
const CSP_LOG = "Hello there! This is Custom Shaders Patch, 0.3.0-preview595. All hooks are set and ready to work.\n";

Deno.test("zip: stored and deflated entries, only the wanted ones; not a zip → null", async () => {
  const zip = await makeZip([
    { name: "log.txt", data: "hello log" },
    { name: "race.ini", data: RACE_INI, store: true },
    { name: "screenshot.jpg", data: new Uint8Array([0xff, 0xd8, 0, 1, 2]) },
    { name: "logs/", data: "", store: true },
  ]);
  assert(isZip(zip));
  const got = await unzip(zip, { want: wantEntry, maxEntryBytes: 1e6, maxTotalBytes: 1e6 });
  const dec = new TextDecoder();
  assertEquals(got!.map((e) => [e.name, dec.decode(e.bytes).slice(0, 9)]), [["log.txt", "hello log"], [
    "race.ini",
    "[HEADER]\n",
  ]]);
  assertEquals(
    await unzip(new TextEncoder().encode("plain text"), { want: () => true, maxEntryBytes: 9, maxTotalBytes: 9 }),
    null,
  );
  assertEquals(await unzip(zip.slice(0, 40), { want: () => true, maxEntryBytes: 1e6, maxTotalBytes: 1e6 }), null);
});

Deno.test("zip: a zip bomb stops at the limit even when the headers lie about sizes", async () => {
  const huge = "A".repeat(3_000_000); // deflates to a few KB
  const zip = await makeZip([{ name: "log.txt", data: huge, claimSize: 10 }, { name: "errors.txt", data: "ok" }]);
  assert(zip.length < 20_000, `compressed: ${zip.length}`);
  const got = await unzip(zip, { want: () => true, maxEntryBytes: 100_000, maxTotalBytes: 200_000 });
  assertEquals(got!.map((e) => e.name), ["errors.txt"]); // the bomb was dropped, the rest read
  assertEquals(await inflateRaw(new Uint8Array([1, 2, 3, 4, 5]), 100), null); // broken data
});

Deno.test("crash report: findings over all its logs, the car / track / CSP of the session", () => {
  const r = analyzeReport([
    { name: "race.ini", text: RACE_INI },
    {
      name: "py_log.txt",
      text: 'Traceback (most recent call last):\n  File "apps/python/helicorsa/helicorsa.py", line 3\n',
    },
    {
      name: "log.txt",
      text: `${CSP_LOG}Video card: NVIDIA GeForce RTX 3060\n${
        filler(400)
      }\nERROR: Cannot load kn5: C:\\Users\\Ali\\content\\cars\\bad_car\\x.kn5 not found\nCRASH in: acs.exe\n`,
    },
    { name: "custom_shaders_patch.log", text: "fine\n" },
  ]);
  assertEquals(r.findings.map((f) => f.id), ["python", "mod"]); // the crash itself is explained
  assertEquals(r.crash, {
    files: ["log.txt", "custom_shaders_patch.log", "py_log.txt"],
    car: "ks_toyota_supra_mkiv",
    track: "shuto_revival_project_beta (heiwajima_pa_n)",
    csp: "0.3.0-preview595",
  });
  assertEquals(r.gpu, "NVIDIA GeForce RTX 3060");
  const text = reportText("crash_20261208_182628.report", 300_000, r);
  assert(text.includes("🔎 <b>بررسی گزارش کرش</b>"));
  assert(text.includes("۳ فایل لاگ"));
  assert(
    text.includes("🏁 موقع کرش: ماشین «ks_toyota_supra_mkiv» · پیست «shuto_revival_project_beta (heiwajima_pa_n)»"),
  );
  assert(text.includes("🧩 لایت‌پچ (CSP): 0.3.0-preview595"));
  assert(text.includes("«helicorsa»") && text.includes("«bad_car»"));
  assert(!text.includes("Ali"), "neither the Windows user nor the driver name");
});

Deno.test("crash report: nothing known → try Kunos content; ini / CSP helpers", () => {
  const r = analyzeReport([{ name: "log.txt", text: "all good\n" }, { name: "race.ini", text: RACE_INI }]);
  assertEquals(r.findings, []);
  const text = reportText("crash_1.report", 1000, r);
  assert(text.includes("تو لاگ‌های این گزارش خطای شناخته‌شده‌ای پیدا نکردم"));
  assert(text.includes("ادمین‌ها همین گزارش رو بررسی می‌کنن"));
  assertEquals(iniValue(RACE_INI, "CAR_0", "MODEL"), "other_car");
  assertEquals(iniValue(RACE_INI, "RACE", "NOPE"), "");
  assertEquals(cspOf("This is Custom Shaders Patch, 0.2.11. All hooks"), "0.2.11");
  assertEquals(cspOf("no csp here"), "");
  assert(wantEntry("logs/log.txt") && wantEntry("race.ini") && !wantEntry("video.ini") && !wantEntry("crash.dmp"));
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
