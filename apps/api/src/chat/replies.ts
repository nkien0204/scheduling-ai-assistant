import type { ChatLanguage } from "../ai/chat.js";
import { utcIsoToZonedParts } from "../schedule/resolve-datetime.js";

export type ReplyItem = { title: string; start: string; end: string; location: string | null };

const pad = (n: number) => String(n).padStart(2, "0");

export function formatWhen(start: string, end: string, timeZone: string, language: ChatLanguage): string {
  const from = utcIsoToZonedParts(start, timeZone);
  const to = utcIsoToZonedParts(end, timeZone);
  const weekday = new Intl.DateTimeFormat(language === "vi" ? "vi-VN" : "en-GB", { timeZone, weekday: "short" }).format(
    new Date(start),
  );
  const clock = (t: { hour: number; minute: number }) => `${pad(t.hour)}:${pad(t.minute)}`;
  return `${weekday} ${pad(from.date.day)}/${pad(from.date.month)}, ${clock(from.time)}–${clock(to.time)}`;
}

// Every sentence the assistant says, except the model's own clarifying
// questions. The wording is fixed so the facts in it always come from code.
export const replies = {
  vi: {
    help: "Mình giúp được về lịch của bạn: hỏi lịch, thêm, dời hoặc huỷ một mục. Ví dụ: “Ngày mai mình có gì?”",
    unclear: "Mình chưa hiểu rõ. Bạn cho mình biết cụ thể mục nào, ngày nào, bắt đầu và kết thúc lúc mấy giờ nhé.",
    noMatchUpcoming: "Mình không thấy mục nào khớp hẳn với câu hỏi. Lịch sắp tới của bạn:",
    nothingUpcoming: "Mình không thấy mục nào khớp, và bạn chưa có lịch nào sắp tới.",
    emptyPeriod: (period: string) => `Bạn không có lịch nào ${period}.`,
    period: (first: string, last: string) => (first === last ? `ngày ${first}` : `từ ${first} đến ${last}`),
    listHeading: (period: string) => `Lịch của bạn ${period}:`,
    foundHeading: "Mình tìm thấy:",
    overlapMark: "trùng giờ",
    created: (what: string) => `Đã thêm: ${what}.`,
    proposeMove: (title: string, from: string, to: string) => `Dời “${title}” từ ${from} sang ${to}?`,
    proposeCancel: (title: string, when: string) => `Huỷ “${title}” (${when})?`,
    overlaps: (titles: string) => `Lưu ý: trùng giờ với ${titles}.`,
    moved: (title: string, to: string) => `Đã dời “${title}” sang ${to}.`,
    cancelled: (title: string) => `Đã huỷ “${title}”.`,
    dismissed: "Vâng, mình giữ nguyên lịch.",
    stale: "Mục này đã thay đổi sau khi mình đề xuất nên mình chưa làm gì. Bạn nhắn lại yêu cầu nhé.",
  },
  en: {
    help: "I can help with your schedule: ask about it, or add, move or cancel an item. For example: “What do I have tomorrow?”",
    unclear: "I didn't quite get that. Which item is it, on what day, and when does it start and end?",
    noMatchUpcoming: "I couldn't find an exact match. Here's what's coming up:",
    nothingUpcoming: "I couldn't find a match, and you have nothing coming up.",
    emptyPeriod: (period: string) => `You have nothing scheduled ${period}.`,
    period: (first: string, last: string) => (first === last ? `on ${first}` : `from ${first} to ${last}`),
    listHeading: (period: string) => `Your schedule ${period}:`,
    foundHeading: "Here's what I found:",
    overlapMark: "overlaps",
    created: (what: string) => `Added: ${what}.`,
    proposeMove: (title: string, from: string, to: string) => `Move “${title}” from ${from} to ${to}?`,
    proposeCancel: (title: string, when: string) => `Cancel “${title}” (${when})?`,
    overlaps: (titles: string) => `Note: this overlaps with ${titles}.`,
    moved: (title: string, to: string) => `Moved “${title}” to ${to}.`,
    cancelled: (title: string) => `Cancelled “${title}”.`,
    dismissed: "OK, I'll leave it as it is.",
    stale: "This item changed after I suggested that, so I didn't do anything. Please ask me again.",
  },
} as const;

export function overlapping<T extends ReplyItem>(item: { start: string; end: string }, others: T[]): T[] {
  const [start, end] = [Date.parse(item.start), Date.parse(item.end)];
  return others.filter((other) => Date.parse(other.start) < end && start < Date.parse(other.end));
}

export function formatItemList(items: ReplyItem[], all: ReplyItem[], timeZone: string, language: ChatLanguage): string {
  return [...items]
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    .map((item) => {
      const clash = overlapping(item, all.filter((other) => other !== item)).length > 0;
      const details = [
        formatWhen(item.start, item.end, timeZone, language),
        item.title,
        ...(item.location ? [item.location] : []),
      ].join(" · ");
      return `• ${details}${clash ? ` (${replies[language].overlapMark})` : ""}`;
    })
    .join("\n");
}
