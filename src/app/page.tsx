import { DaNeonWorkbench } from "@/components/workbench/DaNeonWorkbench";
import { readPunchReplay } from "@/lib/replay/punch";
import { poolLimitCase } from "@/lib/replay/pool-limit";

export default function HomePage() {
  const price = readPunchReplay();
  const pool = poolLimitCase();
  return <DaNeonWorkbench replay={price && pool ? { price, pool } : null} />;
}
