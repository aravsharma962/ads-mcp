// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { InboxResponse, InboxRow } from "@/lib/leadbox/types";
import InboxView from "./InboxView";
import { leadTime } from "./time";

type Answer = { status?: number; body: unknown };
let answers: Record<string, Answer | (() => Answer)>;
const calls: { url: string; method: string; body: any }[] = [];
beforeEach(() => {
  answers = {}; calls.length = 0;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const a = answers[`${method} ${url}`];
    if (!a) throw new Error(`unexpected ${method} ${url}`);
    const r = typeof a === "function" ? a() : a;
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  });
});
afterEach(() => vi.unstubAllGlobals());

const B = "/api/clients/c1/inbox", LIST = `GET ${B}?offset=0`;
const row = (id: string, name: string, o: Partial<InboxRow> = {}): InboxRow => ({
  id, created_time: "2026-12-24T09:00:00Z", form: "Implant form", ad: "Offer banner", status: "new", sale_amount: null, same_number: 0, has_note: false, hidden: false, unreadable: false,
  contact: { name, phone: "98000 00001", dial: "919800000001", email: null, answers: [{ question: "City", answer: "Delhi" }] }, note: null, ...o });
const page = (o: Partial<InboxResponse> = {}): InboxResponse => ({
  state: "ready", demo: false, can_edit: true, is_owner: true, currency: "INR", timezone: "Asia/Kolkata", accounts: ["act_1"],
  forms: [{ id: "f1", form_id: "80001", form_name: "Implant form", page_id: "70001", page_name: "Clinic", external_id: "act_1", last_sync_at: null, problem: null }],
  settings: { keep_days: 180, share_with_meta: false }, results: "on", counts: { new: 2, called: 0, interested: 0, visit_booked: 0, won: 0, not_useful: 0 },
  rows: [row("l1", "Asha Rao"), row("l2", "Kabir")], next: null, due: false, ...o });

describe("InboxView", () => {
  it("offers call and WhatsApp, and search stays on the screen", async () => {
    answers[LIST] = { body: page() };
    render(<InboxView clientId="c1" />);
    expect(await screen.findByRole("link", { name: "Call Asha Rao" })).toHaveAttribute("href", "tel:+919800000001");
    expect(screen.getByRole("link", { name: "WhatsApp Asha Rao" })).toHaveAttribute("href", "https://wa.me/919800000001");
    fireEvent.change(screen.getByLabelText("Search the leads shown below"), { target: { value: "kab" } });
    expect(screen.queryByText("Asha Rao")).toBeNull();
    expect(screen.getByText("Kabir")).toBeInTheDocument();
    expect(calls).toHaveLength(1);
  });
  it("saves a status, moves the counts, asks for the amount after Won, and shows a failure", async () => {
    answers[LIST] = { body: page() };
    answers[`PATCH ${B}/l1`] = { body: { status: "won", sale_amount: null, counted: "yes", told_meta: false } };
    render(<InboxView clientId="c1" />);
    const item = within((await screen.findByText("Asha Rao")).closest("li")!);
    fireEvent.change(item.getByLabelText("Status"), { target: { value: "won" } });
    fireEvent.change(await item.findByLabelText(/Sale amount in INR/), { target: { value: "abc" } });
    fireEvent.click(item.getByRole("button", { name: "Save amount" }));
    expect(item.getByRole("alert")).toHaveTextContent("Enter the amount as a number");
    expect(screen.getByRole("button", { name: "Won 1" })).toBeInTheDocument();
    answers[`PATCH ${B}/l1`] = { status: 409, body: { error: "Someone else changed this lead." } };
    fireEvent.change(item.getByLabelText("Status"), { target: { value: "new" } });
    expect(await item.findByText("Someone else changed this lead.")).toBeInTheDocument();
    expect(item.getByLabelText("Status")).toHaveValue("won");
  });
  it("reads new leads by itself once when it is time, page after page", async () => {
    let n = 0;
    answers[LIST] = () => ({ body: page({ due: true }) });
    answers[`POST ${B}/sync`] = () => ({ body: n++ === 0 ? { added: 2, more: true } : { added: 1, more: false } });
    render(<InboxView clientId="c1" />);
    expect(await screen.findByText("3 new leads added.")).toBeInTheDocument();
    expect(calls.filter((c) => c.method === "POST").map((c) => c.body)).toEqual([{ start: true }, { start: false }]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Get new leads" })).toBeEnabled());
  });
  it("other roles see no person and nothing to press", async () => {
    answers[LIST] = { body: page({ can_edit: false, is_owner: false, due: true, rows: [row("l1", "x", { hidden: true, contact: null })] }) };
    render(<InboxView clientId="c1" />);
    expect(await screen.findByText("Name hidden")).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Get new leads" })).toBeNull();
    expect(calls).toHaveLength(1);
  });
  it("explains each state before it works", async () => {
    answers[LIST] = { body: page({ state: "no_key" }) };
    const { unmount } = render(<InboxView clientId="c1" />);
    expect(await screen.findByText(/Never paste the key into a chat/)).toBeInTheDocument();
    unmount();
    answers[LIST] = { body: page({ state: "no_table" }) };
    render(<InboxView clientId="c1" />);
    expect(await screen.findByText(/021_lead_inbox\.sql/)).toBeInTheDocument();
  });
  it("lets the owner choose forms and then reads them", async () => {
    let on = false;
    answers[LIST] = () => ({ body: page(on ? {} : { forms: [], rows: [], counts: { ...page().counts, new: 0 } }) });
    answers[`GET ${B}/forms?account=act_1`] = { body: { pages: [{ id: "70001", name: "Clinic" }] } };
    answers[`GET ${B}/forms?account=act_1&page=70001`] = { body: { forms: [{ id: "80001", name: "Implant form", active: true, leads: 3 }] } };
    answers[`PUT ${B}/forms`] = () => { on = true; return { body: { ok: true } }; };
    answers[`POST ${B}/sync`] = { body: { added: 0, more: false } };
    render(<InboxView clientId="c1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Choose forms" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /Implant form/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save forms" }));
    expect(await screen.findByText("Asha Rao")).toBeInTheDocument();
    expect(calls.find((c) => c.method === "PUT")!.body).toEqual({ account: "act_1", page_id: "70001", form_ids: ["80001"] });
  });
  it("demo numbers cannot be called", async () => {
    answers[LIST] = { body: page({ demo: true, forms: [] }) };
    render(<InboxView clientId="c1" />);
    await screen.findByText("Asha Rao");
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByRole("button", { name: "Get new leads" })).toBeDisabled();
  });
});

it("shows the time in the client's zone", () => {
  expect(leadTime("2026-12-24T20:00:00Z", "Asia/Kolkata", new Date("2026-12-25T00:00:00Z"))).toMatch(/^25 Dec, 1:30/);
  expect(leadTime("bad", "Asia/Kolkata")).toBe("");
});
