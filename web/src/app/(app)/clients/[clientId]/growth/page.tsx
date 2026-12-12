import GrowthView from "@/components/growth/GrowthView";

export const metadata = { title: "Growth" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  return <GrowthView clientId={clientId} />;
}
