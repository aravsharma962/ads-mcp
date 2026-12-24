"use client";

export default function PrintButton({ primary = false }: { primary?: boolean }) {
  return (
    <button type="button" onClick={() => window.print()} className={primary ? "min-h-[44px] rounded-md bg-black px-5 font-semibold text-white hover:opacity-90" : "min-h-[44px] rounded-md border px-4 font-semibold hover:bg-gray-50"}>
      Print or save as PDF
    </button>
  );
}
