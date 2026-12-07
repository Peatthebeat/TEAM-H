export function ThinkingSkeleton() {
  return (
    <div aria-hidden="true" className="flex w-full max-w-sm flex-col gap-2.5 motion-safe:animate-pulse">
      <div className="h-3 w-full rounded-sm bg-rule-2" />
      <div className="h-3 w-5/6 rounded-sm bg-rule-2" />
      <div className="h-3 w-3/5 rounded-sm bg-rule-2" />
    </div>
  );
}
