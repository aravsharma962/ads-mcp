/** Shown at once after a click, while the page is being fetched. Nothing moves for people who asked for less motion. */
export default function PageLoading() {
  return (
    <div role="status" className="max-w-3xl motion-safe:animate-pulse">
      <span className="sr-only">Loading</span>
      <div className="h-8 w-2/3 bg-gray-100" />
      <div className="mt-3 h-4 w-1/2 bg-gray-100" />
      <div className="mt-8 space-y-4">
        {[0, 1, 2, 3].map((i) => <div key={i} className="h-10 bg-gray-50" />)}
      </div>
    </div>
  );
}
