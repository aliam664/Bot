// Unit tests for supabase/functions/_shared.
import { assertEquals } from "../support/assert.ts";
import { commandRegex } from "../../supabase/functions/_shared/bot.ts";
import { isGroupChat, validGroupId, validUserId } from "../../supabase/functions/_shared/chat.ts";
import { parseIdList } from "../../supabase/functions/_shared/env.ts";
import { splitBar } from "../../supabase/functions/_shared/games.ts";
import { button, keyboard } from "../../supabase/functions/_shared/keyboard.ts";
import { enDigits, faNum, oneLine, playerName } from "../../supabase/functions/_shared/text.ts";
import { tehranDateTimeOrDash } from "../../supabase/functions/_shared/time.ts";
import { isAlreadyDeleted, isNotModified } from "../../supabase/functions/_shared/telegram.ts";

Deno.test("faNum / enDigits round trip", () => {
  assertEquals(faNum(1405), "۱۴۰۵");
  assertEquals(faNum(null), "");
  assertEquals(enDigits("۱۲۳ و ٤٥٦"), "123 و 456");
  assertEquals(enDigits(faNum("x9y0")), "x9y0");
});

Deno.test("oneLine / playerName", () => {
  assertEquals(oneLine("a\r\nb\nc", 3), "a b");
  assertEquals(oneLine(undefined, 5), "");
  assertEquals(playerName({ first_name: "Ali", last_name: "Rezaei" }), "Ali Rezaei");
  assertEquals(playerName({ first_name: " \n " }), "بازیکن");
  assertEquals(playerName(undefined), "بازیکن");
  assertEquals(playerName({ first_name: "x".repeat(100) }).length, 80);
});

Deno.test("commandRegex matches /cmd and /cmd@UHM009_BOT only", () => {
  const re = commandRegex(["chain", "medals"]);
  assertEquals(["/chain", "/medals@UHM009_BOT hi", "/CHAIN"].map((t) => re.test(t)), [true, true, true]);
  assertEquals(["/chainx", "/chain@other_bot", "chain", " /chain"].map((t) => re.test(t)), [
    false,
    false,
    false,
    false,
  ]);
});

Deno.test("chat helpers", () => {
  assertEquals(isGroupChat({ type: "supergroup", id: -100 }), true);
  assertEquals(isGroupChat({ type: "private", id: 5 }), false);
  assertEquals(isGroupChat(undefined), false);
  assertEquals([validUserId("42"), validUserId("0"), validUserId("-1"), validUserId("x")], [42, null, null, null]);
  assertEquals([validGroupId("-1001"), validGroupId("1001"), validGroupId("")], [-1001, null, null]);
});

Deno.test("parseIdList keeps unique numeric ids", () => {
  assertEquals(parseIdList(" 1, 2,abc,2,,07, 3 "), ["1", "2", "3"]);
  assertEquals(parseIdList(""), []);
});

Deno.test("splitBar", () => {
  assertEquals(splitBar(0, 0), { bar: "▫️▫️▫️▫️▫️▫️▫️▫️", pa: 0, pb: 0 });
  assertEquals(splitBar(3, 0), { bar: "🟩".repeat(8), pa: 100, pb: 0 });
  assertEquals(splitBar(1, 1), { bar: "🟩".repeat(4) + "🟦".repeat(4), pa: 50, pb: 50 });
  assertEquals(splitBar(99, 1).bar, "🟩".repeat(7) + "🟦"); // never all green while b > 0
});

Deno.test("keyboard builders", () => {
  assertEquals(keyboard([[button("A", "a:1")]]), { inline_keyboard: [[{ text: "A", callback_data: "a:1" }]] });
});

Deno.test("Telegram error classifiers", () => {
  assertEquals(isNotModified({ description: "Bad Request: message is not modified" }), true);
  assertEquals(isNotModified({}), false);
  assertEquals(isAlreadyDeleted(400, "Bad Request: message to delete not found"), true);
  assertEquals(isAlreadyDeleted(403, "message to delete not found"), false);
});

Deno.test("tehranDateTimeOrDash", () => {
  assertEquals(tehranDateTimeOrDash(null), "—");
  // 2026-03-21T00:00Z is 03:30 in Tehran on 1 Farvardin 1405.
  const s = tehranDateTimeOrDash("2026-03-21T00:00:00Z");
  assertEquals(/۱۴۰۵/.test(s) && /۰۳:۳۰/.test(s), true);
});
