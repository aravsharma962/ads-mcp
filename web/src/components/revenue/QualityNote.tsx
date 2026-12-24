"use client";

import Link from "next/link";
import { useApi } from "../actions/useApi";
import type { QualityResponse } from "@/lib/quality/types";

/** One sentence for the Today screen about an ad whose good leads cost too much. Shows nothing while loading, on any error, or with nothing to say. */
export default function QualityNote({ clientId }: { clientId: string }) {
  const { data } = useApi<QualityResponse>(`/api/clients/${clientId}/quality`);
  if (!data?.note) return null;
  return (
    <p className="max-w-[58ch] bg-marker-soft p-4 text-gray-900">
      {data.note} <span className="text-gray-700">(Last 30 days)</span>{" "}
      <Link href={`/clients/${clientId}/revenue#lead-quality`} className="font-semibold underline underline-offset-4">See lead quality</Link>
    </p>
  );
}
