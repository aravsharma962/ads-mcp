import { DEMO_ADS } from "@/lib/demo/generator";
import { INBOX_STATUSES, type InboxRow, type InboxStatus } from "./types";

/** Made-up leads for the demo client. Nothing is stored. The numbers start with zeros, so no real phone can ring. */
const PEOPLE: [name: string, city: string, hoursAgo: number, ad: number, status: InboxStatus, wants: string, note?: string][] = [
  ["Asha", "Gurugram", 0.4, 0, "new", "Dental implant"], ["Rohan", "Delhi", 1.5, 3, "new", "Smile makeover"], ["Meera", "Gurugram", 3, 5, "new", "Braces or aligners"],
  ["Kabir", "Noida", 5, 0, "called", "Dental implant", "Did not pick up. Try after 6 pm."], ["Divya", "Delhi", 8, 4, "interested", "Dental implant", "Wants the EMI details on WhatsApp."],
  ["Imran", "Gurugram", 20, 1, "called", "Dental implant"], ["Neha", "Delhi", 23, 4, "visit_booked", "Smile makeover", "Saturday 11 am."], ["Sanjay", "Faridabad", 27, 5, "not_useful", "Braces or aligners", "Was looking for a job."],
  ["Pooja", "Gurugram", 31, 0, "interested", "Dental implant"], ["Asha", "Gurugram", 34, 5, "called", "Dental implant"], ["Vikram", "Delhi", 46, 1, "visit_booked", "Dental implant"],
  ["Lakshmi", "Noida", 50, 4, "won", "Dental implant", "Two implants, first part paid."], ["Arjun", "Gurugram", 55, 3, "called", "Smile makeover"], ["Farah", "Delhi", 70, 0, "interested", "Dental implant"],
  ["Gaurav", "Gurugram", 74, 5, "not_useful", "Braces or aligners"], ["Ritu", "Delhi", 80, 3, "called", "Smile makeover"], ["Harpreet", "Gurugram", 95, 4, "interested", "Dental implant"],
  ["Nikhil", "Noida", 101, 1, "called", "Dental implant"], ["Sunita", "Gurugram", 120, 0, "won", "Dental implant"], ["Tarun", "Delhi", 126, 5, "not_useful", "Braces or aligners", "Wrong number."],
  ["Kavya", "Gurugram", 144, 4, "visit_booked", "Smile makeover"], ["Joseph", "Delhi", 150, 3, "called", "Smile makeover"], ["Anita", "Faridabad", 170, 0, "interested", "Dental implant"],
  ["Manoj", "Gurugram", 176, 1, "not_useful", "Dental implant"], ["Zoya", "Delhi", 190, 4, "called", "Dental implant"],
];
const FORMS = ["Implant enquiry form", "Smile makeover form"];

export function demoLeads(canSee: boolean, now = new Date()): InboxRow[] {
  const numberOf = (name: string) => `+91 00000 ${String(PEOPLE.findIndex((p) => p[0] === name) + 1).padStart(5, "0")}`;
  return PEOPLE.map(([name, city, hours, ad, status, wants, note], i) => {
    const phone = numberOf(name);
    return {
      id: `demo-lead-${i + 1}`, created_time: new Date(now.getTime() - hours * 3_600_000).toISOString(), form: FORMS[wants === "Smile makeover" ? 1 : 0], ad: DEMO_ADS[ad].name,
      status, sale_amount: status === "won" ? 45_000 : null, same_number: PEOPLE.filter((p) => p[0] === name).length - 1,
      has_note: !!note, hidden: !canSee, unreadable: false, note: canSee ? note ?? null : null,
      contact: canSee ? { name: `${name} (demo)`, phone, dial: phone.replace(/\D/g, ""), email: `${name.toLowerCase()}@example.com`, answers: [{ question: "City", answer: city }, { question: "What do you need", answer: wants }] } : null,
    };
  });
}

export const countStatuses = (rows: { status: InboxStatus }[]) =>
  Object.fromEntries(INBOX_STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length])) as Record<InboxStatus, number>;
