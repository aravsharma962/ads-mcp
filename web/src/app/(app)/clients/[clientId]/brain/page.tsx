import BrainView from "@/components/brain/BrainView";

export const metadata = { title: "Brain" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  return <BrainView clientId={clientId} />;
}
