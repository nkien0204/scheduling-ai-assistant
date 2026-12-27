// F9: the gateway protocol's validation and small helpers.
import { describe, expect, it } from "vitest";
import { gatewayEventSchema, gatewayResponse, stripLeadingTag, WHATSAPP_TEXT_LIMIT } from "./gateway.js";

describe("gatewayEventSchema", () => {
  it("accepts phone-number and linked-id identities", () => {
    const base = { type: "message", messageId: "3EB01", chatType: "PRIVATE", chatId: "84900000002", text: "hi" };
    expect(gatewayEventSchema.safeParse({ ...base, senderId: "84900000002" }).success).toBe(true);
    expect(gatewayEventSchema.safeParse({ ...base, senderId: "lid:201234567890123", senderAltId: "84900000002" }).success).toBe(true);
  });

  it("rejects raw JIDs and other shapes as sender ids", () => {
    const base = { type: "message", messageId: "3EB01", chatType: "PRIVATE", chatId: "x", text: "hi" };
    expect(gatewayEventSchema.safeParse({ ...base, senderId: "84900000002@s.whatsapp.net" }).success).toBe(false);
    expect(gatewayEventSchema.safeParse({ type: "hello", botNumber: "+84 900" }).success).toBe(false);
  });
});

describe("helpers", () => {
  it("strips a leading tag of the bot's number only", () => {
    expect(stripLeadingTag("@84900000001  ABC234 ", "+84900000001")).toBe("ABC234");
    expect(stripLeadingTag("@84911111111 ABC234", "+84900000001")).toBe("@84911111111 ABC234");
    expect(stripLeadingTag(" lịch mai ", null)).toBe("lịch mai");
  });

  it("caps each reply at the WhatsApp length limit", () => {
    const { replies } = gatewayResponse(["ok", "y".repeat(WHATSAPP_TEXT_LIMIT + 50)]);
    expect(replies[0]).toBe("ok");
    expect(replies[1]!.length).toBe(WHATSAPP_TEXT_LIMIT);
  });
});
