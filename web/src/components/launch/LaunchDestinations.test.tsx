// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import LaunchView from "./LaunchView";

type Reply = (url: string, init?: RequestInit) => unknown;
const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const GGN = { type: "city", key: "1024", name: "Gurugram", region: "Haryana", region_id: "1728", country_code: "IN" };
function serve(extra: Reply = () => undefined) {
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const x = extra(url, init);
    if (x) return x instanceof Response ? x : json(x);
    if (init?.method === "POST") { const step = JSON.parse(String(init.body)).step; return json({ ok: true, id: `12020000000${{ campaign: 1, adset: 2, ad: 3 }[step as "ad"]}`, step }, 201); }
    if (url.includes("/launch/search")) return json({ items: url.includes("kind=interest") ? [{ id: "6003", name: "Dentistry", people: 90 }] : [GGN] });
    return json({ accounts: [{ platform: "meta", external_id: "act_111" }], currency: "INR" });
  });
}
const posts = (end = "/launch") => fetchMock.mock.calls.filter((c) => c[1]?.method === "POST" && String(c[0]).endsWith(end)).map((c) => JSON.parse(c[1].body));
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;

beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); serve(); });
afterEach(() => vi.unstubAllGlobals());

describe("LaunchView destinations and places", () => {
  it("searches after a pause, adds a city with a radius and drops the whole country", async () => {
    render(<LaunchView clientId="c1" isOwner />);
    fireEvent.change(await screen.findByLabelText("Add a city or state"), { target: { value: "G" } });
    for (const v of ["Gu", "Gur", "Guru"]) type("Add a city or state", v);
    fireEvent.click(await screen.findByRole("button", { name: "Gurugram, Haryana, IN" }));
    const searches = fetchMock.mock.calls.filter((c) => String(c[0]).includes("/launch/search"));
    expect(searches).toHaveLength(1);
    expect(String(searches[0][0])).toContain("q=Guru");
    expect((screen.getByLabelText("Countries") as HTMLInputElement).value).toBe("");
    type("Campaign name", "X"); type("Daily budget", "500");
    type("Radius around Gurugram in km", "5");
    expect(screen.getByRole("alert").textContent).toMatch(/17 to 80 km/);
    expect(button(/create paused campaign/i).disabled).toBe(true);
    type("Radius around Gurugram in km", "25");
    type("Interests (optional)", "dent");
    fireEvent.click(await screen.findByRole("button", { name: /Dentistry/ }));
    fireEvent.click(screen.getByLabelText(/Let Meta find similar people/));
    click(/create paused campaign/i);
    fireEvent.change(await screen.findByLabelText("Ad set name"), { target: { value: "City" } });
    click(/create paused ad set/i);
    await screen.findByText(/Ad set created \(paused\)/);
    expect(posts()[1]).toMatchObject({ countries: [], places: [{ ...GGN, radius_km: 25 }], interests: [{ id: "6003", name: "Dentistry" }], similar_people: true });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("removing the last place brings its country back", async () => {
    render(<LaunchView clientId="c1" isOwner />);
    fireEvent.change(await screen.findByLabelText("Add a city or state"), { target: { value: "Guru" } });
    fireEvent.click(await screen.findByRole("button", { name: "Gurugram, Haryana, IN" }));
    click("Remove Gurugram");
    expect((screen.getByLabelText("Countries") as HTMLInputElement).value).toBe("IN");
  });

  it("form: no pixel, Page ID at the ad set, make a form, then a clear summary", async () => {
    serve((url, init) => {
      if (!url.includes("/launch/forms")) return undefined;
      return init?.method === "POST" ? json({ id: "998877665544" }, 201) : { forms: [] };
    });
    render(<LaunchView clientId="c1" isOwner clinic plan={{ noun: "lead", target: 400, objective: "OUTCOME_LEADS" }} />);
    fireEvent.click(await screen.findByRole("radio", { name: "Form on Facebook and Instagram" }));
    expect(screen.queryByLabelText("Pixel ID")).toBeNull();
    type("Campaign name", "Smile"); type("Daily budget", "3000");
    click(/create paused campaign/i);
    fireEvent.change(await screen.findByLabelText("Ad set name"), { target: { value: "City" } });
    expect(button(/create paused ad set/i).disabled).toBe(true);
    type("Page ID", "1000000000001");
    click(/create paused ad set/i);
    await screen.findByText(/no active form yet/);
    click("Make a new form");
    expect((screen.getByLabelText(/check their answers/) as HTMLInputElement).checked).toBe(true);
    type("Form name", "Visit"); type("Privacy policy link", "https://example.com/privacy"); type("Website link after sending", "https://example.com");
    click("Add your own question"); type("Your question 1", "Which branch?");
    click("Create form");
    await waitFor(() => expect((screen.getByLabelText("Form to use") as HTMLSelectElement).value).toBe("998877665544"));
    expect(posts("/forms")[0]).toMatchObject({ page_id: "1000000000001", fields: ["FULL_NAME", "PHONE"], custom_questions: ["Which branch?"], higher_intent: true });
    expect(screen.queryByLabelText("Website URL")).toBeNull();
    type("Ad name", "Ad1"); type("Image URL", "https://cdn.example.com/a.jpg"); type("Primary text", "Book"); type("Headline", "Dental care");
    click(/create paused ad$/i);
    await screen.findByText(/Ad created \(paused\)/);
    const [c, s, ad] = posts();
    expect(c).toMatchObject({ destination: "form", cost_goal: 400 });
    expect(c.pixel_id).toBeUndefined();
    expect(s).toMatchObject({ destination: "form", page_id: "1000000000001", cost_goal: 400 });
    expect(ad).toMatchObject({ destination: "form", lead_form_id: "998877665544", call_to_action_type: "SIGN_UP" });
    const summary = screen.getByRole("region", { name: "Summary" }).textContent!;
    for (const t of ["Everything below is paused", "120200000001", "120200000002", "120200000003", "998877665544", "Leads Centre"]) expect(summary).toContain(t);
  });

  it("WhatsApp: says what counts as a result and sends no link or button", async () => {
    render(<LaunchView clientId="c1" isOwner plan={{ noun: "lead", target: 400, objective: "OUTCOME_LEADS" }} />);
    fireEvent.click(await screen.findByRole("radio", { name: "WhatsApp chat" }));
    expect(screen.getByText(/cost goal is per chat, not per lead/)).toBeInTheDocument();
    type("Campaign name", "Chat"); type("Daily budget", "3000");
    click(/create paused campaign/i);
    fireEvent.change(await screen.findByLabelText("Ad set name"), { target: { value: "City" } });
    type("Page ID", "1000000000001");
    click(/create paused ad set/i);
    fireEvent.change(await screen.findByLabelText("Ad name"), { target: { value: "Ad1" } });
    type("Image URL", "https://cdn.example.com/a.jpg"); type("Primary text", "Hi"); type("Headline", "Chat now");
    click(/create paused ad$/i);
    await screen.findByText(/Ad created \(paused\)/);
    expect(posts()[2]).toEqual({ step: "ad", account: "act_111", ad_set_id: "120200000002", name: "Ad1", page_id: "1000000000001", image_url: "https://cdn.example.com/a.jpg", message: "Hi", headline: "Chat now", destination: "whatsapp" });
  });

  it("property: RERA reminder, and a stop for countries that need the Housing category", async () => {
    render(<LaunchView clientId="c1" isOwner property />);
    await screen.findByText(/RERA registration number in the ad/);
    type("Campaign name", "Towers"); type("Daily budget", "500");
    expect(button(/create paused campaign/i).disabled).toBe(false);
    type("Countries", "IN, GB");
    expect(screen.getByRole("alert").textContent).toMatch(/Housing category/);
    expect(button(/create paused campaign/i).disabled).toBe(true);
    type("Countries", "IN, AE");
    click(/create paused campaign/i);
    await screen.findByText(/Campaign created \(paused\)/);
    expect(posts()[0].countries).toEqual(["IN", "AE"]);
  });

  it("shows a search error in plain words", async () => {
    serve((url) => (url.includes("/launch/search") ? json({ error: "Search is not available right now. Wait a minute and try again." }, 503) : undefined));
    render(<LaunchView clientId="c1" isOwner />);
    fireEvent.change(await screen.findByLabelText("Add a city or state"), { target: { value: "Delhi" } });
    expect((await screen.findByRole("alert")).textContent).toMatch(/not available right now/);
  });
});

it("WhatsApp: says Today counts chats, because it does", async () => {
  render(<LaunchView clientId="c1" isOwner plan={{ noun: "lead", target: 400, objective: "OUTCOME_LEADS" }} />);
  fireEvent.click(await screen.findByRole("radio", { name: "WhatsApp chat" }));
  expect(screen.getByText(/Today counts chats too/)).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/does not count chats/);
});
