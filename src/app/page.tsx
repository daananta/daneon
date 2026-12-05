import { getCoinGeckoModeLabel } from "@/lib/coingecko";
import { DaNeonWorkbench } from "@/components/workbench/DaNeonWorkbench";

export default function HomePage() {
  const apiMode = getCoinGeckoModeLabel();
  return <DaNeonWorkbench initialTierLabel={apiMode.tier} />;
}
