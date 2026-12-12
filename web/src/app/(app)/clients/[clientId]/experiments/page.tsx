import ExperimentsView from "@/components/experiments/ExperimentsView";

export const metadata = { title: "Experiments" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  return <ExperimentsView clientId={clientId} />;
}
