import AlertsView from "@/components/alerts/AlertsView";

export const metadata = { title: "Alerts" };

/** The layout has already checked that this client belongs to the agency. */
export default async function Page({ params }: { params: Promise<{ clientId: string }> }) {
  return <AlertsView clientId={(await params).clientId} />;
}
