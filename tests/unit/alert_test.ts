// Unit tests for the admin alerts (supabase/functions/_shared/alert.ts): what counts as the same
// failure, no secret ever in a message, harmless Telegram answers, the text the admins read.
import { assert, assertEquals } from "../support/assert.ts";
import {
  alertKey,
  alertText,
  errorText,
  isBenign,
  partLabel,
  placeOf,
  redactSecrets,
  ReportedError,
  whoOf,
} from "../../supabase/functions/_shared/alert.ts";

Deno.test("alert key: ids, numbers and quoted names do not make a new failure", () => {
  const a = alertKey("uhm-wordle", "guess", 'db uhm_wd_guess 500 {"chat":-100123,"user":"Ali"}');
  const b = alertKey("uhm-wordle", "guess", 'db uhm_wd_guess 502 {"chat":-100999,"user":"Reza"}');
  assertEquals(a, b);
  assert(alertKey("uhm-wordle", "tick", "x") !== alertKey("uhm-wordle", "guess", "x"), "another part");
  assert(alertKey("uhm-wordle", "guess", "x") !== alertKey("uhm-group-fun", "guess", "x"), "another function");
});

Deno.test("redactSecrets: keys, tokens and JWTs never reach a message", () => {
  const raw = "AIzaSyA1234567890abcdefghijklmnopqrstuv gsk_" + "a".repeat(40) +
    " sk-or-v1-" + "b".repeat(40) + " bot123456789:AAH" + "c".repeat(32) +
    " Bearer abc.def.ghi eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZSJ9.c2lnbmF0dXJl ?key=SECRET1&x=1";
  const out = redactSecrets(raw);
  for (const bad of ["AIzaSy", "gsk_a", "sk-or-v1", "AAHccc", "abc.def", "eyJhbGci", "SECRET1"]) {
    assert(!out.includes(bad), `${bad} in ${out}`);
  }
  assert(out.includes("&x=1"), "the rest stays readable");
});

Deno.test("isBenign: the user's own choices are no bug of the bot", () => {
  assert(isBenign("tg sendMessage: Forbidden: bot was blocked by the user"));
  assert(isBenign("telegram 400: Bad Request: message to delete not found"));
  assert(isBenign("Bad Request: query is too old and response timeout expired"));
  assert(!isBenign("telegram 400: Bad Request: can't parse entities"));
  assert(!isBenign("db uhm_wd_guess 500"));
});

Deno.test("errorText / placeOf: one readable line and our own file:line", () => {
  assertEquals(errorText(new TypeError("x is not a function")), "TypeError: x is not a function");
  assertEquals(errorText(new ReportedError("told")), "told");
  assertEquals(errorText("plain"), "plain");
  assertEquals(errorText(undefined), "خطای نامشخص");
  const e = new Error("boom");
  e.stack = "Error: boom\n    at x (ext:core/01_core.js:1:1)\n" +
    "    at guess (file:///tmp/user_fn_abc_12/source/supabase/functions/uhm-wordle/guess.ts:45:11)";
  assertEquals(placeOf(e), "uhm-wordle/guess.ts:45");
  assertEquals(placeOf("text"), null);
});

Deno.test("whoOf: member, chat and text of a message / a button", () => {
  const w = whoOf({
    message: { chat: { id: -100, type: "supergroup", title: "G" }, from: { id: 5, first_name: "Ali" }, text: "hi" },
  });
  assertEquals(w, { chat: -100, chatTitle: "G", chatType: "supergroup", user: 5, name: "Ali", text: "hi" });
  const b = whoOf({
    callback_query: { data: "fun:close:1", from: { id: 6, first_name: "R" }, message: { chat: { id: 6 } } },
  });
  assertEquals([b.user, b.text, b.chat], [6, "دکمه: fun:close:1", 6]);
  assertEquals(whoOf(null), {});
});

Deno.test("partLabel: Persian names, calls to another function", () => {
  assertEquals(partLabel("chat"), "گپ با ربات");
  assertEquals(partLabel("call uhm-group-fun"), "ارتباط با بازی‌های گروهی");
  assertEquals(partLabel("setup probe"), "setup probe");
});

Deno.test("alertText: what the admins read (HTML-safe, consequence, member told, repeats)", () => {
  const text = alertText(
    "uhm-group-fun",
    { part: "webhook", told: true, detail: "<b>x</b>" },
    "rpc failed <script>",
    "uhm-group-fun/fun/fun.ts:10",
    { chat: -100, chatTitle: "UHM <Chat>", user: 5, name: "Ali & Co", text: "سلام" },
    { repeats: 3, total: 8 },
    Date.UTC(2026, 11, 21, 10, 0, 0),
  );
  assert(text.includes("بازی‌های گروهی") && text.includes("پیام‌های ورودی"));
  assert(text.includes("rpc failed &lt;script&gt;") && text.includes("&lt;b&gt;x&lt;/b&gt;"), "escaped");
  assert(text.includes("گروه UHM &lt;Chat&gt;") && text.includes("Ali &amp; Co"));
  assert(text.includes("۳ بار دیگه") && text.includes("کل: ۸"));
  assert(text.includes("ربات نتونست به این درخواست جواب بده") && text.includes("به کاربر گفته شد"));
  assert(text.includes("uhm-group-fun/fun/fun.ts:10"));
});
