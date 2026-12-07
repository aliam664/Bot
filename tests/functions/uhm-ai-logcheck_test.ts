// «🔎 بررسی لاگ» end to end: a log.txt in the group (via uhm-group-fun → uhm-ai-assistant) or in
// private → downloaded, checked by the rules, answered as a reply; too big / not text; other files ignored.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "../support/assert.ts";
import { sourceEntry } from "../support/suites.ts";
import { loadHandler, runScenario, type Scenario, type TraceEntry } from "../support/world.ts";
import { GROUP, groupMsg, hook, privateMsg } from "../support/updates.ts";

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
