import CopyButton from "@/components/actions/CopyButton";

const COMMAND = "openssl rand -base64 32";

/** Shown while LEADS_ENC_KEY is missing or wrong. Says how to make the key without ever showing or sending one. */
export default function KeySetup({ bad, isOwner }: { bad: boolean; isOwner: boolean }) {
  return (
    <div className="max-w-2xl">
      <h2 className="text-2xl font-bold tracking-tight">Leads from Meta forms</h2>
      <p role="status" className="mt-3 bg-marker-soft p-4 text-gray-900">
        {bad ? "The lead inbox is switched off: LEADS_ENC_KEY is set, but it is not a 32 byte key in base64." : "The lead inbox is switched off until a secret key is set. The key locks names and phone numbers in the database."}
      </p>
      {isOwner ? (
        <>
          <h3 className="mt-6 text-lg font-semibold">How to turn it on</h3>
          <ol className="mt-2 list-decimal space-y-3 pl-5">
            <li>On your own computer, open Terminal (on Windows, Git Bash) and run this command. It prints one line, which is the key.
              <span className="mt-2 flex flex-wrap items-center gap-3"><code className="break-all bg-gray-100 px-3 py-2">{COMMAND}</code><CopyButton text={COMMAND} label="Copy command" /></span>
            </li>
            <li>In Vercel, open the web project, then Settings, Environment Variables. Add LEADS_ENC_KEY with that line as the value.</li>
            <li>Keep a copy in your password manager. If the key is lost, saved leads cannot be opened again.</li>
            <li>Redeploy the web project, then reload this page.</li>
          </ol>
          <p className="mt-4 font-semibold">Never paste the key into a chat, an email or this app.</p>
        </>
      ) : <p className="mt-4">Ask the agency owner to open this page. It shows them what to do.</p>}
    </div>
  );
}
