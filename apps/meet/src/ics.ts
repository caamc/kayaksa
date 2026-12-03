// The calendar file (.ics) a meeting can be downloaded as, to RFC 5545. Kept apart from the routes so it
// can be checked on its own (tests/unit/meet.test.mjs).

/** iCalendar lines are at most 75 octets; longer ones continue on the next line after a space (RFC 5545 s.3.1). */
export function foldIcs(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const dec = new TextDecoder(), out: string[] = [];
  for (let i = 0, max = 75; i < bytes.length; max = 74) {
    let end = Math.min(bytes.length, i + max);
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--; // never cut a character in half
    out.push(dec.decode(bytes.subarray(i, end)));
    i = end;
  }
  return out.join("\r\n ");
}

/** Text values: backslash, semicolon and comma are escaped, and a line break is written as \n (s.3.3.11). */
export const icsText = (s: string) => String(s ?? "").replace(/[\\;,]/g, (x) => "\\" + x).replace(/\r?\n/g, "\\n");
/** Parameter values (a name in CN=) are quoted, because they may hold a comma, colon or semicolon (s.3.2). */
export const icsParam = (s: string) => `"${String(s ?? "").replace(/["\r\n]/g, "")}"`;
const stamp = (iso: string) => iso.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

export interface IcsMeeting { id: string; title: string; starts_at: string; duration_min: number; host_name: string; host_email: string }

/** The whole file for one meeting. `site` is Meet's address; `nowIso` the time the file is made. */
export function meetingIcs(mt: IcsMeeting, site: string, nowIso: string): string {
  const end = new Date(Date.parse(mt.starts_at) + mt.duration_min * 60_000).toISOString();
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Kayak Strategic Advisors//Meet by Kayak//EN", "METHOD:PUBLISH", "BEGIN:VEVENT",
    `UID:${mt.id}@${site.replace(/^https?:\/\//, "")}`, `DTSTAMP:${stamp(nowIso)}`, `DTSTART:${stamp(mt.starts_at)}`, `DTEND:${stamp(end)}`, `SUMMARY:${icsText(mt.title)}`,
    `DESCRIPTION:${icsText(`Join on Meet by Kayak: ${site}/${mt.id}\nSign in at ${site}/login, or open the app.`)}`, `LOCATION:${site}/${mt.id}`, `URL:${site}/${mt.id}`,
    `ORGANIZER;CN=${icsParam(mt.host_name)}:mailto:${mt.host_email}`, "BEGIN:VALARM", "TRIGGER:-PT10M", "ACTION:DISPLAY", "DESCRIPTION:Meeting starts in 10 minutes", "END:VALARM", "END:VEVENT", "END:VCALENDAR"]
    .map(foldIcs).join("\r\n") + "\r\n";
}
