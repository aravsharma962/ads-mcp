import ProfileView from "@/components/profile/ProfileView";

export const metadata = { title: "Business profile" };

export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  const { clientId } = await params;
  return <ProfileView clientId={clientId} />;
}
