import GoogleView from "@/components/google/GoogleView";

export const metadata = { title: "Google Ads" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  return <GoogleView clientId={clientId} />;
}
