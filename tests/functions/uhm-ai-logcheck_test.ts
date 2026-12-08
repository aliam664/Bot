// «🔎 بررسی لاگ» end to end: a log.txt in the group (via uhm-group-fun → uhm-ai-assistant) or in
// private → downloaded, checked by the rules, answered as a reply; too big / not text; other files ignored.
// CSP crash reports (crash_….report, a ZIP) are unpacked in memory and checked the same way.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { sourceEntry } from "../support/suites.ts";
import { loadHandler, runScenario, type Scenario, type TraceEntry } from "../support/world.ts";
import { GROUP, groupMsg, hook, privateMsg, user } from "../support/updates.ts";
import { makeZip } from "../support/zip.ts";

const ai = await loadHandler(sourceEntry("uhm-ai-assistant"));
const fun = await loadHandler(sourceEntry("uhm-group-fun"));
const run = (h: any, slug: string, s: Omit<Scenario, "name">) => runScenario(h, slug, { name: "t", ...s });
const fetches = (t: TraceEntry[]) => t.filter((e) => e.kind === "fetch") as any[];
const tgCalls = (t: TraceEntry[], method: string) =>
  fetches(t).filter((e) => e.url.includes("api.telegram.org/bot") && e.url.endsWith(`/${method}`)).map((e) => e.body);
const response = (t: TraceEntry[]) => t.find((e) => e.kind === "response") as any;

const LOG = "Video card: NVIDIA GeForce GTX 1660 Ti\n" +
  "ERROR: Cannot load kn5: C:\\Users\\Ali\\Desktop\\AC\\content\\cars\\bmw_m4_mod\\bmw.kn5 not found\nCRASH in: acs.exe\n";
const doc = (name: string, size = LOG.length) => ({
  text: undefined,
  document: { file_id: "DOC1", file_unique_id: "u", file_name: name, file_size: size, mime_type: "text/plain" },
});
const files = (text: string) => ({
  getFile: { file_id: "DOC1", file_path: "documents/file_7.txt", file_size: text.length },
  "file_7.txt": { __status: 200, __text: text },
});

Deno.test("log check: a log.txt in the group → a reply naming the broken mod, user folder masked", async () => {
  const t = await run(ai, "uhm-ai-assistant", {
    request: { headers: hook, body: groupMsg("", doc("log.txt")) },
    tg: files(LOG),
  });
  assertEquals(JSON.parse(response(t).text), { handled: true });
  const sent = tgCalls(t, "sendMessage");
  assertEquals(sent.length, 1);
  assertEquals(sent[0].chat_id, GROUP);
  assertEquals(sent[0].reply_parameters.allow_sending_without_reply, true);
  assert(sent[0].text.includes("🔎 <b>بررسی لاگ</b>"));
  assert(sent[0].text.includes("ماشین «bmw_m4_mod»"));
  assert(sent[0].text.includes("🖥 کارت گرافیک: NVIDIA GeForce GTX 1660 Ti"));
  assert(!sent[0].text.includes("Ali"), "the Windows user name is masked");
  assert(!sent[0].text.includes("کرش کرده"), "the crash is explained by the mod");
});

Deno.test("log check: private chat too; too big → asks for a fresh log without downloading; binary → refused", async () => {
  const pv = await run(ai, "uhm-ai-assistant", {
    request: { headers: hook, body: privateMsg(555, "", doc("errors.txt")) },
    tg: files("all good\n"),
  });
  assert(tgCalls(pv, "sendMessage")[0].text.includes("خطای شناخته‌شده‌ای پیدا نکردم"));

  const big = await run(ai, "uhm-ai-assistant", {
    request: { headers: hook, body: privateMsg(556, "", doc("log.txt", 9 * 1024 * 1024)) },
  });
  assertEquals(tgCalls(big, "getFile").length, 0);
  assert(tgCalls(big, "sendMessage")[0].text.includes("این لاگ خیلی بزرگه"));

  const bin = await run(ai, "uhm-ai-assistant", {
    request: { headers: hook, body: privateMsg(557, "", doc("log.txt")) },
    tg: files("MZ\0\0\0binary"),
  });
  assert(tgCalls(bin, "sendMessage")[0].text.includes("این فایل متنی نیست"));
});

Deno.test("log check: other documents are not taken", async () => {
  const t = await run(ai, "uhm-ai-assistant", {
    request: { headers: hook, body: groupMsg("", doc("setup.zip")) },
  });
  assertEquals(JSON.parse(response(t).text), { handled: false });
  assertEquals(tgCalls(t, "sendMessage").length, 0);
});

Deno.test("group-fun: a log file goes to the assistant after the dashboard recorded it", async () => {
  const t = await run(fun, "uhm-group-fun", {
    request: { headers: hook, body: groupMsg("", doc("log.txt")) },
    fn: { "uhm-ai-assistant": { handled: true } },
  });
  const slugs = fetches(t).filter((e) => e.url.includes("/functions/v1/")).map((e) => e.url.split("/functions/v1/")[1]);
  assertEquals(slugs, ["uhm-admin-dashboard", "uhm-ai-assistant"]);
});

// ─── Custom Shaders Patch crash reports (crash_….report = a ZIP of the logs) ─────────────────
const REPORT = "crash_20261208_182628.report";
const reportDoc = (size: number) => ({
  text: undefined,
  caption: "@UHM009_BOT",
  document: { file_id: "DOC1", file_unique_id: "u", file_name: REPORT, file_size: size },
});
const reportFiles = (zip: Uint8Array<ArrayBuffer>) => ({
  getFile: { file_id: "DOC1", file_path: "documents/file_8.report", file_size: zip.length },
  "file_8.report": { __status: 200, __text: zip },
});

Deno.test("crash report: unpacked in memory; findings, car / track and CSP; nothing personal", async () => {
  const zip = await makeZip([
    {
      name: "log.txt",
      data: "Hello there! This is Custom Shaders Patch, 0.3.0-preview595. All hooks are set and ready to work.\n" +
        "Steam ID: 76561198000000001\nVideo card: AMD Radeon RX 6600\n" +
        "ERROR: Weather FX: Pure script failed to load\nCRASH in: acs.exe\n",
    },
    { name: "custom_shaders_patch.log", data: "[CSP] ok\n" },
    { name: "race.ini", data: "[RACE]\nTRACK=ks_nordschleife\nCONFIG_TRACK=\nMODEL=bmw_m4_mod\nDRIVER_NAME=Ali\n" },
    { name: "screenshot.jpg", data: new Uint8Array(5000).fill(7), store: true },
  ]);
  const t = await run(ai, "uhm-ai-assistant", {
    // another sender: one file per person per 20 s
    request: { headers: hook, body: groupMsg("", { ...reportDoc(zip.length), from: user(700) }) },
    tg: reportFiles(zip),
  });
  assertEquals(JSON.parse(response(t).text), { handled: true });
  const sent = tgCalls(t, "sendMessage");
  assertEquals(sent.length, 1);
  const text = sent[0].text;
  assert(text.includes("🔎 <b>بررسی گزارش کرش</b>"), text);
  assert(text.includes(`<code>${REPORT}</code>`));
  assert(text.includes("۲ فایل لاگ"));
  assert(text.includes("🏁 موقع کرش: ماشین «bmw_m4_mod» · پیست «ks_nordschleife»"));
  assert(text.includes("🧩 لایت‌پچ (CSP): 0.3.0-preview595"));
  assert(text.includes("🖥 کارت گرافیک: AMD Radeon RX 6600"));
  assert(text.includes("Pure"), "the weather rule fired");
  assert(!text.includes("76561198000000001") && !text.includes("Ali"));
  assertEquals(tgCalls(t, "sendChatAction").length, 1);
});

Deno.test("crash report: not a readable archive / no logs inside / too big", async () => {
  const pics = await makeZip([{ name: "screenshot.jpg", data: new Uint8Array(100).fill(1) }]);
  const empty = await run(ai, "uhm-ai-assistant", {
    request: { headers: hook, body: privateMsg(601, "", reportDoc(pics.length)) },
    tg: reportFiles(pics),
  });
  assert(tgCalls(empty, "sendMessage")[0].text.includes("نتونستم لاگ‌های داخل این فایل رو بخونم"));

  const broken = new Uint8Array([0x50, 0x4b, 3, 4, 9, 9, 9, 9, 0, 0, 0, 0]);
  const bad = await run(ai, "uhm-ai-assistant", {
    request: { headers: hook, body: privateMsg(602, "", reportDoc(broken.length)) },
    tg: reportFiles(broken),
  });
  assert(tgCalls(bad, "sendMessage")[0].text.includes("نتونستم لاگ‌های داخل این فایل رو بخونم"));

  // a .report that is plain text is checked like a log
  const plain = await run(ai, "uhm-ai-assistant", {
    request: { headers: hook, body: privateMsg(603, "", reportDoc(LOG.length)) },
    tg: files(LOG),
  });
  assert(tgCalls(plain, "sendMessage")[0].text.includes("ماشین «bmw_m4_mod»"));

  const big = await run(ai, "uhm-ai-assistant", {
    request: { headers: hook, body: privateMsg(604, "", reportDoc(9 * 1024 * 1024)) },
  });
  assertEquals(tgCalls(big, "getFile").length, 0);
  assert(tgCalls(big, "sendMessage")[0].text.includes("این گزارش کرش خیلی بزرگه"));
});

Deno.test("group-fun: a crash report goes to the assistant like a log", async () => {
  const t = await run(fun, "uhm-group-fun", {
    request: { headers: hook, body: groupMsg("", reportDoc(1000)) },
    fn: { "uhm-ai-assistant": { handled: true } },
  });
  const slugs = fetches(t).filter((e) => e.url.includes("/functions/v1/")).map((e) => e.url.split("/functions/v1/")[1]);
  assertEquals(slugs, ["uhm-admin-dashboard", "uhm-ai-assistant"]);
});
