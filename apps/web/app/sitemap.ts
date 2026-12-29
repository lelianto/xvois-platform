import { siteMap } from "@/lib/server/crawl-files";
import { publicUrlFromEnv } from "@/lib/server/platform";
import { getSellers } from "@/lib/server/sellers";

export const dynamic = "force-dynamic";

export default () => siteMap(publicUrlFromEnv(), getSellers());
