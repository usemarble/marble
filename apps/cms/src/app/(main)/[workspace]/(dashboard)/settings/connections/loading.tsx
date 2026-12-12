import { Skeleton } from "@marble/ui/components/skeleton";
import { DashboardBody } from "@/components/layout/wrapper";

export default function Loading() {
  return (
    <DashboardBody size="compact">
      <div className="space-y-3 rounded-[20px] bg-surface p-4">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-36 rounded-xl bg-background" />
      </div>
    </DashboardBody>
  );
}
