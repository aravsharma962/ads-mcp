import PlanView from "@/components/plans/PlanView";

export const metadata = { title: "Plan" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  return <PlanView clientId={clientId} />;
}
