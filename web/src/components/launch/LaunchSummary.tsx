type Line = { label: string; name: string; id: string };

/** What exists in Meta now and what a person still has to do. */
export default function LaunchSummary({ lines, where, destination, conversions, property }: {
  lines: Line[]; where: string; destination: "website" | "form" | "whatsapp"; conversions: boolean; property: boolean;
}) {
  const todo = [
    "Open Meta Ads Manager and check the ad, the budget and the audience.",
    ...(property ? ["Check that the RERA registration number is in the ad."] : []),
    ...(destination === "form" ? ["Open the form preview in Meta and send a test lead.", "Decide who calls the leads. They arrive in Leads Centre in Meta Business Suite, not in this app."] : []),
    ...(destination === "whatsapp" ? ["Check that a WhatsApp number is connected to the Page. Without it the ad cannot run.", "Make sure someone answers new chats quickly."] : []),
    ...(destination === "website" ? [conversions ? "Check that the pixel records a test result on the website." : "Open the website link on a phone and check it."] : []),
    "Turn on the campaign, the ad set and the ad in Ads Manager. All three are off now.",
  ];
  return (
    <section aria-label="Summary" className="space-y-5 bg-gray-100 p-5">
      <div>
        <h2 className="text-2xl font-bold tracking-tight">Your campaign is ready to check</h2>
        <p className="mt-1 text-gray-700">Everything below is paused. Nothing is being spent.</p>
      </div>
      <dl className="border-t border-gray-300 text-sm">
        {lines.map((l) => (
          <div key={l.label} className="flex gap-4 border-b border-gray-300 py-2.5">
            <dt className="w-20 shrink-0 font-semibold">{l.label}</dt><dd className="min-w-0 break-words">{l.name}<span className="block text-gray-600">ID {l.id}</span></dd>
          </div>
        ))}
        <div className="flex gap-4 border-b border-gray-300 py-2.5"><dt className="w-20 shrink-0 font-semibold">Places</dt><dd className="min-w-0 break-words">{where}</dd></div>
      </dl>
      <div>
        <h3 className="font-semibold">Left to do</h3>
        <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm">{todo.map((t) => <li key={t}>{t}</li>)}</ol>
      </div>
    </section>
  );
}
