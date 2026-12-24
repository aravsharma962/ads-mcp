import { firstPlan, type BulkPlan } from "./plan";

/** A filled-in example for the demo client. The web addresses are never opened by this app. */
export const demoPlan = (target: number | null): BulkPlan => ({
  ...firstPlan({ objective: "OUTCOME_LEADS", target: target ?? 400 }),
  campaign_name: "Dental check-up", adset_name: "Gurugram, 25 to 55", daily_budget: "3000", pixel_id: "100000000001", page_id: "100000000000001", link_url: "https://example.com/book",
  pictures: ["clinic-front", "reception", "team"].map((n) => ({ media_kind: "image" as const, source: "url" as const, url: `https://example.com/${n}.jpg`, label: "example.com" })),
  texts: [
    { message: "Book a dental check-up at a time that suits you. Evening slots are open all week.", headline: "Pick your time", description: "" },
    { message: "Not sure what a visit costs? See the price list before you book.", headline: "Prices before you book", description: "" },
    { message: "Two chairs, one team, no long wait. Tell us your day and we will call you back.", headline: "We call you back", description: "" },
  ],
});
