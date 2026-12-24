import InboxView from "@/components/leadbox/InboxView";

export const metadata = { title: "Lead inbox" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  return <InboxView clientId={clientId} />;
}
